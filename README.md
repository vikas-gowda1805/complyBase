# ComplyBase Frontend

The web frontend for ComplyBase, an AI-powered GST and TDS compliance
assistant for small businesses. This repository contains the Vite web app
only; backend services are not included.

## Requirements

- Node.js 18 or newer
- npm

## Run locally

```sh
npm install
npm run dev
```

Set the Firebase Web App values in `js/firebase-config.js` to enable Firebase
authentication and Firestore. Features that call backend services also require
the separately hosted ComplyBase backend.

## Production build

```sh
npm run build
```

The generated site is written to `dist/`.
