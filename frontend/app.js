const urlParams = new URLSearchParams(window.location.search);
let room = urlParams.get('room');
if (!room) {
    // Generate a secure, URL-friendly random 8-character ID
    room = Array.from(window.crypto.getRandomValues(new Uint8Array(4)))
            .map(b => b.toString(16).padStart(2, '0')).join('');
    window.history.replaceState(null, '', `?room=${room}`);
}

const inviteLink = document.getElementById('inviteLink');
if (inviteLink) inviteLink.value = window.location.href;

const linkTypeSelect = document.getElementById('linkTypeSelect');
if(linkTypeSelect && inviteLink) {
    // Attempt to pull the config IPs dynamically from the backend
    fetch('/api/config')
        .then(res => res.json())
        .then(config => {
            const isHttps = window.location.protocol === 'https:';
            const protocol = isHttps ? 'https://' : 'http://';
            
            linkTypeSelect.innerHTML = '';
            
            const addOption = (label, val) => {
                if(!val) return;
                const opt = document.createElement('option');
                // Use standard location port if no explicit val is given (Current Mode), otherwise build URL
                opt.value = val === window.location.host ? 
                    `${window.location.origin}/chat.html?room=${room}` :
                    `${protocol}${val}:${config.port}/chat.html?room=${room}`;
                opt.innerText = label;
                linkTypeSelect.appendChild(opt);
            };

            // Capture the exact domain/IP they are currently on
            addOption('Current (Auto)', window.location.host);
            
            // Only add domain if the current host is ACTUALLY a domain (not localhost or an IP)
            const isDomain = !(/^[0-9.]+$/.test(window.location.hostname)) && window.location.hostname !== 'localhost';
            
            if (isDomain) {
                // If they are on a shiny domain, just offer that clean link
                addOption(`Domain (${window.location.hostname})`, window.location.host);
                linkTypeSelect.selectedIndex = 1;
                inviteLink.value = linkTypeSelect.options[1].value;
            } else {
                addOption('Localhost', config.local);
                addOption('LAN (Network)', config.network);
                addOption('External WAN', config.external);
            }

            linkTypeSelect.onchange = (e) => {
                inviteLink.value = e.target.value;
            };
        })
        .catch(err => console.warn('Could not load IP config from server'));
}

const protocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://';
const host = window.location.host; // Automatically grabs localhost, an IP, or a domain name.
const ws = new WebSocket(`${protocol}${host}?room=${room}`);
let keyPair, sharedKey;
let peerPublicKey = null;

const log = (msg, type='system') => {
    const logEl = document.getElementById('log');
    logEl.innerHTML += `<div class="${type}">${msg}</div>`;
    logEl.scrollTop = logEl.scrollHeight;
};

// 1. Generate local ECDH Key Pair
async function generateKeys() {
    keyPair = await window.crypto.subtle.generateKey(
        { name: "ECDH", namedCurve: "P-256" },
        true, ["deriveKey"]
    );
    log("Generated ephemeral ECDH key pair.");
}

// 2. Derive Shared AES-GCM Key
async function deriveSecretKey(peerPubJwk) {
    const peerKeyInfo = await window.crypto.subtle.importKey(
        "jwk", peerPubJwk,
        { name: "ECDH", namedCurve: "P-256" },
        true, []
    );
    
    sharedKey = await window.crypto.subtle.deriveKey(
        { name: "ECDH", public: peerKeyInfo },
        keyPair.privateKey,
        { name: "AES-GCM", length: 256 },
        false, ["encrypt", "decrypt"]
    );
    log("Shared secret negotiated. E2E channel established.", "dec");
    document.getElementById('msg').disabled = false;
    document.getElementById('sendBtn').disabled = false;
    document.getElementById('callBtn').disabled = false;
}

// 3. Encrypt Payload
async function encryptPayload(payloadObj) {
    const enc = new TextEncoder();
    const iv = window.crypto.getRandomValues(new Uint8Array(12));
    const cipher = await window.crypto.subtle.encrypt(
        { name: "AES-GCM", iv: iv },
        sharedKey, enc.encode(JSON.stringify(payloadObj))
    );
    return { iv: Array.from(iv), cipher: Array.from(new Uint8Array(cipher)) };
}

// 4. Decrypt Payload
async function decryptPayload(encryptedObj) {
    const iv = new Uint8Array(encryptedObj.iv);
    const cipher = new Uint8Array(encryptedObj.cipher);
    const pt = await window.crypto.subtle.decrypt(
        { name: "AES-GCM", iv: iv }, sharedKey, cipher
    );
    const decryptedStr = new TextDecoder().decode(pt);
    return JSON.parse(decryptedStr);
}

ws.onopen = async () => {
    log("Connected to blind relay.");
    await generateKeys();
    
    // Broadcast our public key to the relay
    const exportedPubKey = await window.crypto.subtle.exportKey("jwk", keyPair.publicKey);
    ws.send(JSON.stringify({ type: 'pubkey', key: exportedPubKey }));
};

ws.onmessage = async (e) => {
    const data = JSON.parse(e.data);
    
    if (data.type === 'pubkey' && !peerPublicKey) {
        log("Received peer's public key.");
        peerPublicKey = data.key;
        await deriveSecretKey(peerPublicKey);
        
        // Send ours back so they can derive the same secret
        const exportedPubKey = await window.crypto.subtle.exportKey("jwk", keyPair.publicKey);
        ws.send(JSON.stringify({ type: 'pubkey', key: exportedPubKey }));
    }
    
    if (data.type === 'msg') {
        try {
            const decryptedData = await decryptPayload(data.payload);
            
            if (decryptedData.type === 'chat') {
                log(`[${decryptedData.sender}]: ${decryptedData.text}`, "dec");
            } else if (decryptedData.type === 'webrtc') {
                handleSignalingData(decryptedData.signal);
            }
        } catch (err) {
            log(`Failed to decrypt message.`, "system");
        }
    }
};

ws.onclose = () => {
    log("Connection to secure relay lost. Session wiped.", "system");
    document.getElementById('callBtn').disabled = true;
    document.getElementById('sendBtn').disabled = true;
    document.getElementById('msg').disabled = true;
    endCall();
};

ws.onerror = (err) => {
    log("Relay connection error.", "system");
    endCall();
};

// WebRTC Logic
let peerConnection;
let localStream;
let screenStream;
let isMuted = false;
let pendingOffer = null;
let iceQueue = [];
const config = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

// Device Selection
document.getElementById('micSelect').onclick = async function() {
    if (this.options.length > 1) return; // Already loaded
    try {
        await navigator.mediaDevices.getUserMedia({ audio: true });
        const devices = await navigator.mediaDevices.enumerateDevices();
        const mics = devices.filter(d => d.kind === 'audioinput');
        this.innerHTML = '<option value="">🎤 Default Mic</option>' + 
            mics.map(m => `<option value="${m.deviceId}">🎤 ${m.label || 'Unknown Mic'}</option>`).join('');
    } catch (e) {
        log("Mic permission denied for device list.", "system");
    }
};

document.getElementById('micSelect').onchange = async function() {
    if (!peerConnection || !localStream) return;
    try {
        const audioConstraints = this.value ? { deviceId: { exact: this.value } } : true;
        const newStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
        const newTrack = newStream.getAudioTracks()[0];
        
        const sender = peerConnection.getSenders().find(s => s.track.kind === 'audio');
        if (sender) await sender.replaceTrack(newTrack);
        
        localStream.getAudioTracks().forEach(t => t.stop());
        localStream.removeTrack(localStream.getAudioTracks()[0]);
        localStream.addTrack(newTrack);
        newTrack.enabled = !isMuted;
        log("Microphone changed.", "system");
    } catch (e) {
        log("Failed to change microphone.", "system");
    }
};

function enhanceAudioSDP(sdp) {
    // Force Opus to use stereo and maximum bitrate (510kbps)
    let sdpLines = sdp.split('\r\n');
    let modifiedSdp = [];
    for (let i = 0; i < sdpLines.length; i++) {
        const line = sdpLines[i];
        if (line.startsWith('a=fmtp:') && line.includes('111')) { // 111 is standard for Opus
            const newFmtp = line + ';stereo=1;sprop-stereo=1;maxaveragebitrate=510000';
            modifiedSdp.push(newFmtp);
        } else {
            modifiedSdp.push(line);
        }
    }
    return modifiedSdp.join('\r\n');
}

async function startPeerConnection() {
    if (peerConnection) return;
    peerConnection = new RTCPeerConnection(config);

    try {
        const micId = document.getElementById('micSelect').value;
        const audioConstraints = micId ? { deviceId: { exact: micId } } : true;
        localStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
        localStream.getTracks().forEach(track => peerConnection.addTrack(track, localStream));
    } catch (e) {
        log("Could not access microphone.", "system");
    }

    peerConnection.onnegotiationneeded = async () => {
        try {
            const offer = await peerConnection.createOffer();
            offer.sdp = enhanceAudioSDP(offer.sdp);
            await peerConnection.setLocalDescription(offer);
            const encrypted = await encryptPayload({ type: 'webrtc', signal: { sdp: peerConnection.localDescription } });
            ws.send(JSON.stringify({ type: 'msg', payload: encrypted }));
        } catch (err) {
            log("Renegotiation failed.", "system");
        }
    };

    peerConnection.onicecandidate = async (event) => {
        if (event.candidate) {
            const encrypted = await encryptPayload({ type: 'webrtc', signal: { ice: event.candidate } });
            ws.send(JSON.stringify({ type: 'msg', payload: encrypted }));
        }
    };

    peerConnection.ontrack = (event) => {
        if (event.track.kind === 'video') {
            const remoteVideo = document.getElementById('remoteVideo');
            remoteVideo.srcObject = event.streams[0];
            remoteVideo.style.display = 'block';
            document.getElementById('pipBtn').style.display = 'block';
            document.getElementById('pipBtn').disabled = false;

            // Automatically hide video and PIP button when the stream ends/stops
            const hideVideo = () => {
                remoteVideo.srcObject = null;
                remoteVideo.style.display = 'none';
                document.getElementById('pipBtn').style.display = 'none';
                if (document.pictureInPictureElement) {
                    document.exitPictureInPicture().catch(() => {});
                }
            };

            // Listen to stream and track removals as WebRTC relies on mute/removetrack to detect a killed screen
            event.track.onended = hideVideo;
            event.track.onmute = hideVideo;
            event.streams[0].onremovetrack = hideVideo;
            
        } else {
            document.getElementById('remoteAudio').srcObject = event.streams[0];
        }
    };
}

document.getElementById('callBtn').onclick = async () => {
    log("Calling...", "system");
    await startPeerConnection();
    
    document.getElementById('callBtn').style.display = 'none';
    document.getElementById('endCallBtn').style.display = 'block';
    document.getElementById('endCallBtn').disabled = false;

    // Show mute/screen buttons
    document.getElementById('muteBtn').style.display = 'block';
    document.getElementById('muteBtn').disabled = false;
    document.getElementById('screenShareBtn').style.display = 'block';
    document.getElementById('screenShareBtn').disabled = false;

    // Note: onnegotiationneeded handles creating and sending the initial offer
};

function endCall() {
    if (peerConnection) {
        peerConnection.close();
        peerConnection = null;
    }
    if (localStream) {
        localStream.getTracks().forEach(track => track.stop());
        localStream = null;
    }
    if (screenStream) {
        screenStream.getTracks().forEach(track => track.stop());
        screenStream = null;
    }
    
    // Reset video and audio tags
    const remoteVideo = document.getElementById('remoteVideo');
    remoteVideo.srcObject = null;
    remoteVideo.style.display = 'none';
    document.getElementById('remoteAudio').srcObject = null;
    
    log("Call ended.", "system");

    // Reset buttons
    document.getElementById('callBtn').style.display = 'block';
    document.getElementById('endCallBtn').style.display = 'none';
    document.getElementById('muteBtn').style.display = 'none';
    document.getElementById('screenShareBtn').style.display = 'none';
    document.getElementById('pipBtn').style.display = 'none';
    document.getElementById('incomingCallPopup').style.display = 'none';
    if (document.pictureInPictureElement) {
        document.exitPictureInPicture().catch(() => {});
    }
    isMuted = false;
    document.getElementById('muteBtn').innerText = '🎤';
    pendingOffer = null;
    iceQueue = [];
}

document.getElementById('pipBtn').onclick = async () => {
    const video = document.getElementById('remoteVideo');
    try {
        if (document.pictureInPictureElement) {
            await document.exitPictureInPicture();
        } else if (video.srcObject) {
            // Check for standard API
            if (video.requestPictureInPicture) {
                await video.requestPictureInPicture();
            } 
            // Fallback for Safari
            else if (video.webkitSetPresentationMode) {
                video.webkitSetPresentationMode('picture-in-picture');
            } 
            else {
                log("Picture-in-Picture is not supported by your browser.", "system");
            }
        }
    } catch (err) {
        log("Failed to enter Picture-in-Picture: " + err.message, "system");
    }
};

document.getElementById('muteBtn').onclick = () => {
    if (localStream) {
        isMuted = !isMuted;
        localStream.getAudioTracks().forEach(track => track.enabled = !isMuted);
        document.getElementById('muteBtn').innerText = isMuted ? '🔇' : '🎤';
        log(isMuted ? "You muted your microphone." : "You unmuted your microphone.", "system");
    }
};

document.getElementById('screenShareBtn').onclick = async () => {
    if (!peerConnection) return;

    try {
        if (!screenStream) {
            log("Prompting for screen share...", "system");
            // Request native resolution and try for 60fps screen share
            screenStream = await navigator.mediaDevices.getDisplayMedia({
                video: {
                    frameRate: { ideal: 60 }
                },
                audio: false
            });

            const screenTrack = screenStream.getVideoTracks()[0];
            // Prioritize crisp text and detail over smooth motion if it has to choose
            screenTrack.contentHint = 'detail';
            const sender = peerConnection.addTrack(screenTrack, screenStream);

            // Prioritize H.264 codec to leverage hardware (GPU) acceleration!
            try {
                const transceivers = peerConnection.getTransceivers();
                const videoTransceiver = transceivers.find(t => t.sender === sender);
                if (videoTransceiver && RTCRtpSender.getCapabilities) {
                    const codecs = RTCRtpSender.getCapabilities('video').codecs;
                    const h264Codecs = codecs.filter(c => c.mimeType.toLowerCase() === 'video/h264');
                    const otherCodecs = codecs.filter(c => c.mimeType.toLowerCase() !== 'video/h264');
                    
                    if (h264Codecs.length > 0 && typeof videoTransceiver.setCodecPreferences === 'function') {
                        videoTransceiver.setCodecPreferences([...h264Codecs, ...otherCodecs]);
                        log("Hardware acceleration (H.264) requested for stream.", "system");
                    }
                }
            } catch (err) {
                console.warn("Could not set codec preferences", err);
            }

            // Dynamically remove standard bitrate caps for the video track
            try {
                const params = sender.getParameters();
                if (!params.encodings || params.encodings.length === 0) {
                    params.encodings = [{}];
                }
                // Allow the video to burst up to 25 Mbps if the network can handle it
                params.encodings[0].maxBitrate = 25000000; 
                await sender.setParameters(params);
            } catch (err) {
                console.warn("High bitrate configuration not supported by this browser.", err);
            }

            screenTrack.onended = () => {
                log("Screen sharing stopped.", "system");
                if (peerConnection && sender) {
                    peerConnection.removeTrack(sender);
                }
                screenStream = null;
                document.getElementById('screenShareBtn').innerText = '📺';
            };
            
            document.getElementById('screenShareBtn').innerText = '⛔'; // Indicator that we are sharing
        } else {
            // Unshare screen manually
            const sender = peerConnection.getSenders().find(s => s.track && s.track.kind === 'video');
            if (sender) {
                peerConnection.removeTrack(sender);
            }
            screenStream.getTracks().forEach(track => track.stop());
            screenStream = null;
            document.getElementById('screenShareBtn').innerText = '📺';
            log("Screen sharing stopped.", "system");
        }
    } catch (e) {
        log(`Screen share cancelled or failed: ${e.name || e.message}`, "system");
    }
};

document.getElementById('endCallBtn').onclick = async () => {
    endCall();
    // Notify peer
    const encrypted = await encryptPayload({ type: 'webrtc', signal: { hangup: true } });
    ws.send(JSON.stringify({ type: 'msg', payload: encrypted }));
};

document.getElementById('acceptCallBtn').onclick = async () => {
    document.getElementById('incomingCallPopup').style.display = 'none';
    if (!pendingOffer) return;
    
    log("Call accepted. Connecting...", "system");
    await startPeerConnection();
    await peerConnection.setRemoteDescription(new RTCSessionDescription(pendingOffer));
    
    const answer = await peerConnection.createAnswer();
    answer.sdp = enhanceAudioSDP(answer.sdp);
    await peerConnection.setLocalDescription(answer);
    
    document.getElementById('callBtn').style.display = 'none';
    document.getElementById('endCallBtn').style.display = 'block';
    document.getElementById('endCallBtn').disabled = false;
    document.getElementById('muteBtn').style.display = 'block';
    document.getElementById('muteBtn').disabled = false;
    document.getElementById('screenShareBtn').style.display = 'block';
    document.getElementById('screenShareBtn').disabled = false;

    const encrypted = await encryptPayload({ type: 'webrtc', signal: { sdp: peerConnection.localDescription } });
    ws.send(JSON.stringify({ type: 'msg', payload: encrypted }));

    // Drain queued ICE candidates
    for (const ice of iceQueue) {
        if (ice) await peerConnection.addIceCandidate(new RTCIceCandidate(ice)).catch(() => {});
    }
    iceQueue = [];
    pendingOffer = null;
};

document.getElementById('declineCallBtn').onclick = async () => {
    document.getElementById('incomingCallPopup').style.display = 'none';
    log("You declined the incoming call.", "system");
    pendingOffer = null;
    iceQueue = [];
    
    const encrypted = await encryptPayload({ type: 'webrtc', signal: { declined: true } });
    ws.send(JSON.stringify({ type: 'msg', payload: encrypted }));
};

async function handleSignalingData(signal) {
    if (signal.hangup) {
        endCall();
        log("Call ended.", "system");
        return;
    }

    if (signal.declined) {
        endCall();
        log("The other person declined the call.", "system");
        return;
    }

    // Intercept initial offer specifically so we can ask the user instead of instantly picking up
    if (signal.sdp && signal.sdp.type === 'offer') {
        // If we are already in a call, we treat this as negotiation (like adding screen share tracks)
          if (peerConnection) {
            const answer = await peerConnection.createAnswer();
            answer.sdp = enhanceAudioSDP(answer.sdp);
            await peerConnection.setLocalDescription(answer);
            const encrypted = await encryptPayload({ type: 'webrtc', signal: { sdp: peerConnection.localDescription } });
            ws.send(JSON.stringify({ type: 'msg', payload: encrypted }));
            return;
        }

        // Otherwise, it's a brand new call
        log("Incoming call...", "system");
        pendingOffer = signal.sdp;
        document.getElementById('incomingCallPopup').style.display = 'flex';
        return; 
    }

    // Queue ICE candidates if we haven't accepted the call and created the connection yet
    if (!peerConnection && signal.ice) {
        iceQueue.push(signal.ice);
        return;
    }

    if (!peerConnection) await startPeerConnection(); 

    if (signal.sdp) {
        await peerConnection.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        // We only process 'answer' here now, as 'offer' is handled above
        if (signal.sdp.type === 'answer') {
            log("Call connected!", "system");
        }
    } else if (signal.ice) {
        if (peerConnection.remoteDescription) {
            await peerConnection.addIceCandidate(new RTCIceCandidate(signal.ice));
        } else {
            iceQueue.push(signal.ice);
        }
    }
}

document.getElementById('sendBtn').onclick = async () => {
    const input = document.getElementById('msg');
    const usernameInput = document.getElementById('username');
    const text = input.value;
    const username = usernameInput.value.trim() || 'Anonymous';
    if (!text) return;

    const encrypted = await encryptPayload({ type: 'chat', text, sender: username });
    
    log(`[${username}]: ${text}`);
    ws.send(JSON.stringify({ type: 'msg', payload: encrypted }));
    input.value = '';
};

// Allow pressing enter to send
document.getElementById('msg').addEventListener('keypress', function (e) {
    if (e.key === 'Enter') {
        document.getElementById('sendBtn').click();
    }
});