# GhostChat (E2EE Chat & Calls)

A highly secure, anonymous, and ephemeral communication platform featuring End-to-End Encrypted (E2EE) text messaging, crystal-clear voice calls, and high-fidelity screen sharing. Built with Node.js, WebSockets, and WebRTC.

## Core Features

- **Total Privacy**: True End-to-End Encryption using AES-GCM 256 via the native Web Crypto API. The backend acts strictly as a "blind relay" server and cannot read any messages.
- **Crystal Clear Voice Calls**: Deeply integrated P2P WebRTC audio streams, optimized for full stereo Opus at a massive 510 kbps bitrate. Includes customizable mic inputs and instant mute toggles.
- **HQ Screen Sharing**: Share your screen at its native resolution, targeting 60 FPS and up to 25 Mbps bandwidth. Automatically falls back to H.264 codecs to trigger GPU hardware acceleration! Also supports Picture-in-Picture (PiP) mode.
- **Private Rooms**: Dynamically generates isolated, unique room identifiers (e.g., `?room=a1b2c3d4`) so multiple pairs of people can simultaneously use the server without bleeding into each other's chats.
- **Incoming Call Management**: Never get ambushed with an open mic. Receive stylish in-app prompts to explicitly Accept or Decline incoming WebRTC call offers.
- **Ephemeral & Anonymous**: No databases, no logs, and no accounts required. Set a temporary tab-scoped username. Once the browser loop closes, all keys and session data vanish forever.

## Project Structure

- `backend/`: Contains the Node.js server (`server.js`) and its dependencies. It serves the frontend static files and manages the websocket routing logic per room.
- `frontend/`: Contains the client-side code:
  - `index.html`: The informational landing page.
  - `chat.html`: The secure messaging and VoIP interface.
  - `app.js`: Connects to websockets, handles cryptographic key exchanges, drives the WebRTC connection logic, and manipulates the DOM.
  - `style.css`: App styling.

## Getting Started

### Local Development

1. Open your terminal and navigate to the `backend` directory:
   ```bash
   cd backend
   ```
2. Install the necessary dependencies (including `express` and `ws`):
   ```bash
   npm install
   ```
3. Start the server:
   ```bash
   node server.js
   ```
4. Open your web browser and navigate to `http://localhost:8080`. The backend automatically serves the frontend interface!

## Hosting Options (All-in-one)

Since the backend now serves the frontend files, you only need to host the `backend` folder! Here are the steps for a free service like **Render** or **Railway**:

1. Push your code to a GitHub repository.
2. Sign up on **Render** (render.com) or **Railway** (railway.app).
3. Create a new **Web Service**.
4. Connect your GitHub account and select this repository.
5. Setup the service settings:
   - **Root Directory:** `backend`
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
6. Deploy! The service will provide an HTTPS URL automatically. The WebSocket connection will automatically scale to securely use `wss://` on the cloud URL.
