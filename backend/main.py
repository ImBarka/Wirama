import os
import re
import asyncio
import logging
from pathlib import Path
from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, field_validator
import httpx
from dotenv import load_dotenv
from huggingface_hub import InferenceClient

try:
    from backend.mood_map import MOOD_MAP, ALL_TRACKS, TRACKS_BY_ID
except ImportError:
    from mood_map import MOOD_MAP, ALL_TRACKS, TRACKS_BY_ID

load_dotenv()

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
log = logging.getLogger("wirama")

app = FastAPI(title="Wirama API")

# Frontend is served from the same FastAPI server, so the browser uses
# same-origin requests and CORS is not needed. Allow localhost for dev
# (opening frontend/index.html directly with the Live Server VSCode extension etc).
_DEV_ORIGINS = [
    "http://localhost:5500",
    "http://127.0.0.1:5500",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]
_extra = [o.strip() for o in os.getenv("CORS_ORIGINS", "").split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_DEV_ORIGINS + _extra,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

HF_TOKEN = os.getenv("HF_TOKEN", "")
YOUTUBE_API_KEY = os.getenv("YOUTUBE_API_KEY", "")
TEXT_MODEL = "j-hartmann/emotion-english-distilroberta-base"
IMAGE_MODEL = "trpakov/vit-face-expression"
MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB
HF_TIMEOUT_SECONDS = 20.0
FALLBACK_CONFIDENCE = 0.0  # signal to the UI that we did not actually classify

EMOTION_TO_MOOD = {
    # text model labels
    "joy":      "happy",
    "sadness":  "melancholic",
    "anger":    "angry",
    "fear":     "anxious",
    "neutral":  "calm",
    "disgust":  "angry",
    "surprise": "energetic",
    # image model labels
    "happy":    "happy",
    "sad":      "sad",
    "angry":    "angry",
    "contempt": "melancholic",
}

DEFAULT_MOOD = "calm"

if not HF_TOKEN:
    log.warning("HF_TOKEN is not set — HuggingFace classification will fail and fall back to '%s'", DEFAULT_MOOD)
hf_client = InferenceClient(api_key=HF_TOKEN) if HF_TOKEN else None
FRONTEND_DIR = Path(__file__).parent.parent / "frontend"

# ── Indonesian keyword → mood (fast path) ──
ID_KEYWORDS: dict[str, list[str]] = {
    "happy": [
        "senang", "bahagia", "gembira", "ceria", "riang", "girang",
        "sukacita", "suka cita",
    ],
    "sad": [
        "sedih", "menangis", "nelangsa", "pilu", "haru", "susah",
        "menderita", "patah hati", "hancur",
    ],
    "angry": [
        "marah", "kesal", "benci", "jengkel", "murka", "dongkol",
        "sebel", "emosi", "frustrasi",
    ],
    "anxious": [
        "cemas", "khawatir", "gugup", "gelisah", "resah", "takut",
        "panik", "was-was", "deg-degan",
    ],
    "energetic": [
        "energik", "bersemangat", "semangat", "berapi", "antusias",
        "aktif", "termotivasi", "siap", "kuat", "penuh energi",
    ],
    "calm": [
        "tenang", "damai", "santai", "rileks", "adem", "nyaman",
        "tenteram", "sejuk", "hening",
    ],
    "melancholic": [
        "rindu", "kangen", "nostalgia", "kehilangan", "duka",
        "suka lara", "galau", "melow", "mellow", "sepi", "sunyi",
        "kesepian", "hampa", "kosong", "sendu",
    ],
    "focused": [
        "fokus", "konsentrasi", "serius", "belajar", "kerja",
        "produktif", "tekun",
    ],
    "romantic": [
        "romantis", "cinta", "mencintai", "tercinta", "kasih sayang",
        "sayang", "tersayang", "kekasih", "jatuh cinta", "asmara",
    ],
    "hopeful": [
        "harapan", "berharap", "optimis", "bangkit", "yakin bisa",
        "tidak menyerah", "pantang menyerah", "masa depan", "mimpi besar",
    ],
    "confident": [
        "percaya diri", "pede", "berani", "tangguh", "mantap",
        "siap tempur", "tak gentar", "tegar",
    ],
    "dreamy": [
        "melamun", "berkhayal", "membayangkan", "lamunan", "khayalan",
        "fantasi", "mengawang", "menerawang",
    ],
}

# Deterministic tie-breaker order when two moods score equally.
# More specific / stronger moods come first so they win ties over the generic ones.
_MOOD_PRIORITY = [
    "angry", "anxious", "sad", "melancholic",
    "romantic", "dreamy",
    "confident", "energetic", "hopeful", "happy",
    "focused", "calm",
]

# Pre-computed at module level — not rebuilt on every call
_ALL_ID_WORDS: frozenset[str] = frozenset(
    kw for kws in ID_KEYWORDS.values() for kw in kws
)

INDONESIAN_STOPWORDS: frozenset[str] = frozenset({
    "yang", "dan", "di", "ke", "dari", "dengan", "adalah", "ini", "itu",
    "ada", "tidak", "bisa", "saya", "aku", "kamu", "kita", "kami", "untuk",
    "karena", "tapi", "juga", "sudah", "belum", "sedang", "akan", "baru",
    "masih", "lagi", "ya", "iya", "atau", "mau", "ingin", "sangat", "sekali",
    "banget", "pun", "lah", "sih", "nih", "dong", "deh", "kok", "kan",
    "rasanya", "merasa", "perasaan", "hati", "jiwa",
})

_WORD_RE = re.compile(r"[a-zA-Z\-]+")


def _keyword_matches(keyword: str, text: str) -> bool:
    """Word-boundary aware match. Multi-word keywords use substring match."""
    if " " in keyword or "-" in keyword:
        return keyword in text
    pattern = r"(?<![a-zA-Z])" + re.escape(keyword) + r"(?![a-zA-Z])"
    return bool(re.search(pattern, text))


def detect_indonesian_mood(text: str) -> tuple[str, float] | None:
    text_lower = text.lower()
    scores: dict[str, int] = {}
    for mood, keywords in ID_KEYWORDS.items():
        hits = sum(1 for kw in keywords if _keyword_matches(kw, text_lower))
        if hits:
            scores[mood] = hits
    if not scores:
        return None
    top_score = max(scores.values())
    # Deterministic tie-break by priority order
    top = next(m for m in _MOOD_PRIORITY if scores.get(m) == top_score)
    confidence = min(0.90, 0.60 + top_score * 0.10)
    return top, confidence


def looks_indonesian(text: str) -> bool:
    words = set(_WORD_RE.findall(text.lower()))
    return bool((words & INDONESIAN_STOPWORDS) | (words & _ALL_ID_WORDS))


async def translate_to_english(text: str) -> str:
    if hf_client is None:
        return text
    try:
        result = await asyncio.wait_for(
            asyncio.to_thread(
                hf_client.translation,
                text,
                model="Helsinki-NLP/opus-mt-id-en",
            ),
            timeout=HF_TIMEOUT_SECONDS,
        )
        return result.translation_text if hasattr(result, "translation_text") else str(result)
    except Exception as e:
        log.warning("translation failed: %s", e)
        return text


def build_response(mood_key: str, confidence: float, source: str = "ai") -> dict:
    mood = MOOD_MAP.get(mood_key) or MOOD_MAP[DEFAULT_MOOD]
    resolved_key = mood_key if mood_key in MOOD_MAP else DEFAULT_MOOD
    return {
        "mood": resolved_key,
        "label": mood["label"],
        "source": source,           # "ai" (text/image classification) or "manual" (mood picker)
        "confidence": round(confidence, 4),
        "energy": mood["energy"],
        "genres": mood["genres"],
        "bpm_range": mood["bpm_range"],
        "atmosphere": mood["atmosphere"],
        "tracks": mood["tracks"],
    }


def top_from_classifications(results) -> tuple[str, float]:
    if not results:
        raise ValueError("Empty classification result")
    top = max(results, key=lambda x: x.score)
    return top.label.lower(), float(top.score)


class TextRequest(BaseModel):
    text: str

    @field_validator("text")
    @classmethod
    def text_not_empty_and_not_too_long(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Teks tidak boleh kosong")
        if len(v) > 500:
            raise ValueError("Teks maksimal 500 karakter")
        return v


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/moods")
def list_moods():
    """Return all available moods so the frontend can render a manual picker."""
    return {
        "moods": [
            {
                "key": k,
                "label": v["label"],
                "energy": v["energy"],
                "genres": v["genres"],
                "bpm_range": v["bpm_range"],
                "atmosphere": v["atmosphere"],
                "track_count": len(v["tracks"]),
            }
            for k, v in MOOD_MAP.items()
        ]
    }


@app.get("/mood/{mood_key}")
def get_mood(mood_key: str):
    """Manual mood pick — user chose the mood themselves, so confidence is 1.0
    and the response is flagged source='manual'."""
    if mood_key not in MOOD_MAP:
        raise HTTPException(status_code=404, detail="Mood tidak ditemukan")
    return build_response(mood_key, 1.0, source="manual")


@app.get("/search")
def search_catalog(q: str, limit: int = 20):
    """Search the local curated catalog by title / artist / mood label.

    This is intentionally NOT a YouTube search — the catalog is finite and
    we have rich metadata (mood, genres) for every track. Use /search/youtube
    when you have a specific title+artist and need a playable video id."""
    q_clean = (q or "").strip().lower()
    if not q_clean:
        return {"results": [], "total": 0}
    if len(q_clean) > 100:
        raise HTTPException(status_code=400, detail="Query terlalu panjang")
    limit = max(1, min(50, limit))

    # Score: 3 = title prefix, 2 = title substring, 1 = artist substring, 1 = mood/genre substring
    scored: list[tuple[int, dict]] = []
    for t in ALL_TRACKS:
        title_l = t["title"].lower()
        artist_l = t["artist"].lower()
        score = 0
        if title_l.startswith(q_clean):
            score = 3
        elif q_clean in title_l:
            score = 2
        elif q_clean in artist_l:
            score = 1
        elif q_clean in t["mood_label"].lower() or any(q_clean in g.lower() for g in t["genres"]):
            score = 1
        if score:
            scored.append((score, t))

    scored.sort(key=lambda pair: (-pair[0], pair[1]["title"].lower()))
    return {
        "results": [t for _, t in scored[:limit]],
        "total": len(scored),
    }


@app.get("/tracks/{track_id}")
def get_track(track_id: str):
    """Resolve a saved playlist track ID back to full metadata.

    Frontend stores only IDs in localStorage; this endpoint hydrates them so
    a renamed track in mood_map doesn't silently desync the saved playlist."""
    t = TRACKS_BY_ID.get(track_id)
    if not t:
        raise HTTPException(status_code=404, detail="Track tidak ditemukan")
    return t


@app.post("/detect/text")
async def detect_text(req: TextRequest):
    text = req.text
    mood_key = DEFAULT_MOOD
    confidence = FALLBACK_CONFIDENCE

    # Layer 1 — Indonesian keyword detection (fast, offline)
    id_result = detect_indonesian_mood(text)
    if id_result:
        mood_key, confidence = id_result
        return build_response(mood_key, confidence)

    # Layer 2 — translate if Indonesian, then run HF model
    text_for_model = text
    if looks_indonesian(text):
        text_for_model = await translate_to_english(text)
        log.info("translated id→en (len=%d → %d)", len(text), len(text_for_model))

    # Layer 3 — HF emotion classifier
    if hf_client is not None:
        try:
            results = await asyncio.wait_for(
                asyncio.to_thread(
                    hf_client.text_classification,
                    text_for_model,
                    model=TEXT_MODEL,
                ),
                timeout=HF_TIMEOUT_SECONDS,
            )
            emotion, confidence = top_from_classifications(results)
            mood_key = EMOTION_TO_MOOD.get(emotion, DEFAULT_MOOD)
        except asyncio.TimeoutError:
            log.warning("HF text_classification timed out — using fallback")
        except Exception as e:
            log.warning("HF text_classification error: %s — using fallback", e)

    return build_response(mood_key, confidence)


@app.get("/search/youtube")
async def search_youtube(title: str, artist: str):
    if not YOUTUBE_API_KEY:
        return {"video_id": None}
    query = f"{title} {artist} official"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(
                "https://www.googleapis.com/youtube/v3/search",
                params={
                    "q": query,
                    "part": "snippet",
                    "type": "video",
                    "maxResults": 1,
                    "key": YOUTUBE_API_KEY,
                },
            )
            resp.raise_for_status()
            items = resp.json().get("items", [])
            if items:
                return {"video_id": items[0]["id"]["videoId"]}
    except Exception as e:
        log.warning("youtube search failed: %s", e)
    return {"video_id": None}


@app.post("/detect/image")
async def detect_image(file: UploadFile = File(...)):
    mood_key = DEFAULT_MOOD
    confidence = FALLBACK_CONFIDENCE

    if not (file.content_type or "").startswith("image/"):
        raise HTTPException(status_code=415, detail="File harus berupa gambar")

    # Reject oversize uploads BEFORE buffering the whole body into RAM.
    declared_size = getattr(file, "size", None)
    if declared_size is not None and declared_size > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Ukuran gambar maksimal 5 MB")

    # Stream-read with a hard cap so a missing Content-Length can't exhaust memory.
    buf = bytearray()
    while True:
        chunk = await file.read(64 * 1024)
        if not chunk:
            break
        buf.extend(chunk)
        if len(buf) > MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413, detail="Ukuran gambar maksimal 5 MB")
    image_bytes = bytes(buf)

    if hf_client is not None:
        try:
            results = await asyncio.wait_for(
                asyncio.to_thread(
                    hf_client.image_classification,
                    image_bytes,
                    model=IMAGE_MODEL,
                ),
                timeout=HF_TIMEOUT_SECONDS,
            )
            emotion, confidence = top_from_classifications(results)
            mood_key = EMOTION_TO_MOOD.get(emotion, DEFAULT_MOOD)
        except asyncio.TimeoutError:
            log.warning("HF image_classification timed out — using fallback")
        except Exception as e:
            log.warning("HF image_classification error: %s — using fallback", e)

    return build_response(mood_key, confidence)


# Mount frontend AFTER all API routes
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
