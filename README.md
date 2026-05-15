<div align="center">

# Wirama

**Feel the music that matches you.**

AI-powered mood-to-music recommender that detects how you feel from a text description or a facial photo and returns a curated playlist of 15 tracks tuned to your mood.

[![Python](https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.110%2B-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![HuggingFace](https://img.shields.io/badge/%F0%9F%A4%97%20Hugging%20Face-Inference-FFD21E)](https://huggingface.co/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

</div>

---

## Overview

**Wirama** *(Indonesian: rhythm)* bridges emotional state and music. Describe how you feel — in English, Indonesian, or both — or upload a selfie. Wirama maps you to one of **12 curated moods** and hands back a **15-track playlist** mixing international hits with Indonesian artists.

The app also functions as a lightweight music library: search across the catalog, build playlists, and stream tracks inline. Playlists persist locally in your browser — no account, no telemetry.

## Features

- **Hybrid mood detection** — three-layer pipeline: instant offline Indonesian keyword matching, optional ID→EN translation, then HuggingFace emotion classification.
- **Facial expression analysis** — upload a photo, get a mood via `trpakov/vit-face-expression`.
- **12 moods, 178 tracks** — happy, sad, angry, anxious, focused, energetic, calm, melancholic, romantic, hopeful, confident, dreamy. ~50/50 international and Indonesian.
- **Spotify-style UI** — fixed left sidebar with nav and your playlists, responsive down to mobile.
- **Catalog search** — scored full-text search (title prefix > title substring > artist > genre).
- **In-app playback** — YouTube IFrame API; no Spotify account required.
- **Privacy-respecting** — no analytics, no logging of user input, secrets stay in `.env`.

## Tech Stack

| Layer        | Stack                                                                |
| ------------ | -------------------------------------------------------------------- |
| **Backend**  | FastAPI, Pydantic v2, httpx, HuggingFace Inference API               |
| **Frontend** | Vanilla JavaScript, CSS Grid, YouTube IFrame API                     |
| **Models**   | `j-hartmann/emotion-english-distilroberta-base` (text emotion)<br>`trpakov/vit-face-expression` (facial expression)<br>`Helsinki-NLP/opus-mt-id-en` (translation) |
| **Storage**  | Browser `localStorage` for playlists (no database)                   |

## Getting Started

### Prerequisites

- Python **3.10+**
- A free [HuggingFace access token](https://huggingface.co/settings/tokens) (Read role)
- *Optional:* a [YouTube Data API v3 key](https://console.cloud.google.com/apis/credentials) — without it, the player falls back to opening a YouTube search in a new tab

### Installation

```bash
git clone https://github.com/ImBarka/Wirama.git
cd Wirama

# Configure environment
cp .env.example .env
# Open .env and paste your HF_TOKEN (and YOUTUBE_API_KEY if you have one)

# Install dependencies
pip install -r backend/requirements.txt

# Run
uvicorn backend.main:app --reload
```

The app is served at **http://localhost:8000** — FastAPI hosts the API and the static frontend together. Interactive API docs at **http://localhost:8000/docs**.

### Environment Variables

| Variable          | Required | Purpose                                                |
| ----------------- | -------- | ------------------------------------------------------ |
| `HF_TOKEN`        | Yes      | HuggingFace inference token                            |
| `YOUTUBE_API_KEY` | No       | Enables YouTube video lookup for in-app playback       |
| `CORS_ORIGINS`    | No       | Extra allowed origins (comma-separated)                |
| `LOG_LEVEL`       | No       | Defaults to `INFO`                                     |

## API Reference

| Method | Endpoint                            | Description                                                       |
| ------ | ----------------------------------- | ----------------------------------------------------------------- |
| `GET`  | `/health`                           | Health check                                                      |
| `POST` | `/detect/text`                      | Detect mood from text input (`{ text: string }`)                  |
| `POST` | `/detect/image`                     | Detect mood from facial photo (multipart upload, max 5 MB)        |
| `GET`  | `/moods`                            | List all available moods with metadata                            |
| `GET`  | `/mood/{key}`                       | Get the curated playlist for a specific mood (manual pick)        |
| `GET`  | `/search?q={q}&limit={n}`           | Scored full-text search across the catalog                        |
| `GET`  | `/tracks/{id}`                      | Resolve a track ID to full metadata (used by stored playlists)    |
| `GET`  | `/search/youtube?title=&artist=`    | Find a YouTube video ID for a track                               |

## Project Structure

```text
Wirama/
├── backend/
│   ├── __init__.py
│   ├── main.py            # FastAPI app, routing, mood detection pipeline
│   ├── mood_map.py        # 12 moods × ~15 curated tracks, flat ALL_TRACKS index
│   └── requirements.txt
├── frontend/
│   ├── index.html         # Single-page app shell with sidebar layout
│   ├── style.css          # Design tokens + components
│   └── app.js             # Tabs, search, playlists, YouTube mini-player
├── .env.example
├── .gitignore
├── LICENSE
└── README.md
```

## Deployment

### Single service (recommended) — Render

The FastAPI server mounts the frontend at `/`, so one web service is enough.

1. Push to GitHub.
2. Create a **Web Service** on [render.com](https://render.com).
3. **Build command:** `pip install -r backend/requirements.txt`
4. **Start command:** `uvicorn backend.main:app --host 0.0.0.0 --port $PORT`
5. Add environment variables `HF_TOKEN` and (optional) `YOUTUBE_API_KEY` in the dashboard.

### Split deployment

To host the frontend separately on Vercel or Netlify, point at the `frontend/` directory, set `API_BASE` in [`frontend/app.js`](frontend/app.js) to your backend URL, and add the frontend's origin to `CORS_ORIGINS` on the backend.

## Security

- `.env` is gitignored — secrets never leave your machine.
- Image uploads are capped at **5 MB** on both client and server. The server stream-reads with a hard byte cap, so a missing `Content-Length` header can't exhaust memory.
- HuggingFace inference calls time out after **20 seconds**.
- `/search/youtube` is unauthenticated. If you deploy publicly, place a rate-limit in front of it so your YouTube quota isn't drained by abuse.
- Same-origin in production (frontend served by FastAPI); CORS is locked down to localhost dev origins by default.

## Acknowledgments

- HuggingFace for hosted inference of the underlying emotion and vision models.
- The Indonesian indie scene — Tulus, Hindia, Payung Teduh, Pamungkas, and many others — for half of the catalog.

## License

Released under the [MIT License](LICENSE).
