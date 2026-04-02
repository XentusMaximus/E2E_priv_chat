const express = require('express');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const url = require('url');
const os = require('os');
const https = require('https');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

let serverLocalIp = '127.0.0.1';
let serverExternalIp = null;
const PORT = process.env.PORT || 8080;

const interfaces = os.networkInterfaces();
for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
        if (iface.family === 'IPv4' && !iface.internal) {
            serverLocalIp = iface.address;
            break;
        }
    }
}

https.get('https://api.ipify.org', (res) => {
    let raw = '';
    res.on('data', chunk => raw += chunk);
    res.on('end', () => { serverExternalIp = raw; });
}).on('error', () => {});

app.get('/api/config', (req, res) => {
    res.json({
        local: 'localhost',
        network: serverLocalIp,
        external: serverExternalIp,
        port: PORT
    });
});

app.use(express.static(path.join(__dirname, '../frontend')));

wss.on('connection', function connection(ws, req) {
    const query = url.parse(req.url, true).query;
    ws.roomId = query.room || 'default';

    ws.on('message', function incoming(message) {
        console.log(`[Relay sees opaque blob] Room ${ws.roomId}: ${message.toString().substring(0, 60)}...`);
        wss.clients.forEach(function each(client) {
            if (client !== ws && client.roomId === ws.roomId && client.readyState === WebSocket.OPEN) {
                client.send(message.toString());
            }
        });
    });
});

server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server is running!`);
    console.log(`- Local Access: http://localhost:${PORT}`);
    console.log(`- Network Access: http://${serverLocalIp}:${PORT}`);
    if(serverExternalIp) {
        console.log(`- External Access: http://${serverExternalIp}:${PORT} (Requires Port Forwarding)`);
    } else {
        setTimeout(() => {
            if(serverExternalIp) console.log(`- External Access: http://${serverExternalIp}:${PORT} (Requires Port Forwarding)`);
            else console.log(`- External Access: [Failed to retrieve external IP]`);
        }, 2000);
    }
    console.log(`Blind relay websocket listening on all interfaces at port ${PORT}`);
}); 
