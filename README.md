# ComplyBase

ComplyBase is a GST and TDS compliance assistant for Indian small and micro
businesses. This repository includes the Vite frontend and FastAPI backend.

## Requirements

- Node.js 18 or newer
- Python 3.10 or newer
- A Gemini API key for AI-powered backend features
- A Firebase project for authentication and Firestore

## Setup

From the project root, install the frontend dependencies:

```bat
npm.cmd install
```

Create and install the backend environment:

```bat
python -m venv backend/venv
backend\venv\Scripts\python.exe -m pip install -r backend/requirements.txt
```

Copy `backend/.env.example` to `backend/.env` and set your Gemini API key.
Keep real keys and service-account files out of Git.

To enable Firebase authentication and Firestore, set the Firebase Web App
values in `js/firebase-config.js`.

## Run locally

Start both services together:

```bat
npm.cmd run dev:all
```

Or start them separately:

```bat
npm.cmd run dev
```

```bat
backend\venv\Scripts\python.exe -m uvicorn main:app --app-dir backend --reload --port 8000
```

The frontend is at `http://localhost:5173`. The backend is at
`http://localhost:8000`. On Windows, `start-frontend.bat` and
`start-backend.bat` can also be used to start the services.

## Build and test

Build the frontend:

```bat
npm.cmd run build
```

With the backend running, run its smoke test:

```bat
backend\venv\Scripts\python.exe -m backend.smoke_test
```

Firebase security rules are in `firestore.rules` and `storage.rules`.
