import os
import re
import html as html_lib
import json
import time
import difflib
import base64
import asyncio
import random
import secrets
import hashlib
import hmac
import urllib.parse
import urllib.request
from typing import List, Dict, Any, Optional, Tuple

import requests
import httpx
import yt_dlp
import sqlite3
from dotenv import load_dotenv

from fastapi import FastAPI, Query, Request, Response, HTTPException, Depends, Header
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

# Load environment variables
load_dotenv()

is_dev = os.environ.get("ENV", "production").lower() == "development"

# Safe console logging helper for Windows cp1252 character map safety
def safe_log(msg: str):
    try:
        print(msg, flush=True)
    except Exception:
        try:
            print(msg.encode('ascii', errors='replace').decode('ascii'), flush=True)
        except Exception:
            pass

# Initialize FastAPI with security best-practices:
# - Debug mode disabled
# - API documentation hidden in production to prevent information disclosure
app = FastAPI(
    title="Swarify Music",
    description="Spotify-style Ad-Free Background Music Streaming API with AI Playlist Generation",
    version="4.0",
    debug=False,
    docs_url="/docs" if is_dev else None,
    redoc_url="/redoc" if is_dev else None,
    openapi_url="/openapi.json" if is_dev else None
)

# Global unhandled exception handler to prevent leaking stack traces or internal paths
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    safe_log(f"[Unhandled Error] {request.method} {request.url.path}: {exc}")
    return JSONResponse(
        status_code=500,
        content={"error": "An internal server error occurred. Please try again later."}
    )

# ==============================================================================
# Security: Authentication, Password Hashing & Admin Authorization
# ==============================================================================
ADMIN_SECRET_KEY = os.environ.get("ADMIN_SECRET_KEY", "").strip()
ADMIN_PASSWORD_HASH = os.environ.get("ADMIN_PASSWORD_HASH", "").strip()

def hash_password(password: str, salt: Optional[bytes] = None) -> str:
    """
    Hashes a password using PBKDF2-HMAC-SHA256 with 600,000 iterations (OWASP recommendation).
    Format: pbkdf2:sha256:600000$<salt_hex>$<derived_key_hex>
    """
    if not isinstance(password, str) or not password:
        raise ValueError("Password must be a non-empty string")
    if salt is None:
        salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 600000)
    return f"pbkdf2:sha256:600000${salt.hex()}${dk.hex()}"

def verify_password(password: str, hashed: str) -> bool:
    """Verifies a password against PBKDF2 hash using constant-time comparison."""
    if not password or not hashed or not isinstance(hashed, str):
        return False
    try:
        parts = hashed.split('$')
        if len(parts) != 3:
            return False
        algo_header, salt_hex, expected_hex = parts
        header_parts = algo_header.split(':')
        if len(header_parts) != 3 or header_parts[0] != 'pbkdf2':
            return False
        hash_name = header_parts[1]
        iterations = int(header_parts[2])
        salt = bytes.fromhex(salt_hex)
        expected_dk = bytes.fromhex(expected_hex)
        actual_dk = hashlib.pbkdf2_hmac(hash_name, password.encode('utf-8'), salt, iterations)
        return secrets.compare_digest(actual_dk, expected_dk)
    except Exception:
        return False

def verify_admin_access(
    request: Request,
    admin_key: Optional[str] = Query(None, description="Admin secret key query parameter"),
    x_admin_token: Optional[str] = Header(None, alias="X-Admin-Token"),
    authorization: Optional[str] = Header(None)
) -> bool:
    """
    Protects administrative and diagnostic endpoints.
    Requires valid token matching ADMIN_SECRET_KEY or ADMIN_PASSWORD_HASH.
    """
    token = x_admin_token or admin_key or ""
    if not token and authorization:
        if authorization.lower().startswith("bearer "):
            token = authorization[7:].strip()

    current_secret = (os.environ.get("ADMIN_SECRET_KEY") or ADMIN_SECRET_KEY or "").strip()
    current_hash = (os.environ.get("ADMIN_PASSWORD_HASH") or ADMIN_PASSWORD_HASH or "").strip()

    if current_hash and token:
        if verify_password(token, current_hash):
            return True

    if current_secret and token:
        if secrets.compare_digest(token, current_secret):
            return True

    if not current_secret and not current_hash:
        current_env = os.environ.get("ENV", "production").lower()
        if current_env == "development":
            return True
        raise HTTPException(
            status_code=403,
            detail="Admin access is disabled in production. Set ADMIN_SECRET_KEY in environment."
        )

    raise HTTPException(
        status_code=401,
        detail="Unauthorized: Admin authentication required.",
        headers={"WWW-Authenticate": "Bearer"}
    )

# ==============================================================================
# Security: Rate Limiting & Client IP Detection
# ==============================================================================
class InMemoryRateLimiter:
    """Thread-safe sliding-window rate limiter preventing API abuse and brute-force."""
    def __init__(self):
        self._records: Dict[str, List[float]] = {}
        self._last_cleanup = time.time()

    def is_allowed(self, key: str, max_requests: int, window_seconds: float = 60.0) -> Tuple[bool, int]:
        now = time.time()
        if now - self._last_cleanup > 300:
            self._cleanup(now)

        timestamps = self._records.setdefault(key, [])
        cutoff = now - window_seconds
        timestamps = [t for t in timestamps if t > cutoff]
        self._records[key] = timestamps

        if len(timestamps) >= max_requests:
            retry_after = int(max(1, window_seconds - (now - timestamps[0])))
            return False, retry_after

        timestamps.append(now)
        return True, 0

    def _cleanup(self, now: float):
        cutoff = now - 3600
        keys_to_del = [k for k, v in self._records.items() if not v or v[-1] < cutoff]
        for k in keys_to_del:
            self._records.pop(k, None)
        self._last_cleanup = now

RATE_LIMITER = InMemoryRateLimiter()

def get_client_ip(request: Request) -> str:
    """Extracts client IP safely from forwarded headers or connection."""
    x_forwarded = request.headers.get("x-forwarded-for")
    if x_forwarded:
        return x_forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"

# GZip compression for mobile network efficiency (compresses all responses > 500 bytes)
app.add_middleware(GZipMiddleware, minimum_size=500)

# ==============================================================================
# Security: Strict CORS Configuration
# ==============================================================================
ALLOWED_ORIGINS_ENV = os.environ.get("ALLOWED_ORIGINS", "").strip()
if ALLOWED_ORIGINS_ENV:
    ALLOWED_ORIGINS = [o.strip() for o in ALLOWED_ORIGINS_ENV.split(",") if o.strip()]
    ALLOW_ALL_ORIGINS = "*" in ALLOWED_ORIGINS
else:
    ALLOW_ALL_ORIGINS = True
    ALLOWED_ORIGINS = ["*"]

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if ALLOW_ALL_ORIGINS else ALLOWED_ORIGINS,
    allow_credentials=False if ALLOW_ALL_ORIGINS else True,
    allow_methods=["GET", "POST", "HEAD", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "Range", "X-Admin-Token", "Accept"],
    expose_headers=["Content-Range", "Accept-Ranges", "Content-Length"],
    max_age=86400
)

# ==============================================================================
# Security: Comprehensive HTTP Headers & Rate Limiting Middleware
# ==============================================================================
@app.middleware("http")
async def security_and_rate_limiting_middleware(request: Request, call_next):
    # Enforce Rate Limiting
    client_ip = get_client_ip(request)
    path = request.url.path

    if path.startswith("/api/ai-playlist"):
        allowed, retry = RATE_LIMITER.is_allowed(f"ai:{client_ip}", max_requests=12, window_seconds=60.0)
    elif path.startswith("/api/sync/save"):
        allowed, retry = RATE_LIMITER.is_allowed(f"sync_save:{client_ip}", max_requests=15, window_seconds=60.0)
    elif path.startswith("/api/sync/generate-code"):
        allowed, retry = RATE_LIMITER.is_allowed(f"sync_gen:{client_ip}", max_requests=30, window_seconds=60.0)
    elif path.startswith("/api/sync/load"):
        allowed, retry = RATE_LIMITER.is_allowed(f"sync_load:{client_ip}", max_requests=45, window_seconds=60.0)
    elif path.startswith("/api/admin"):
        allowed, retry = RATE_LIMITER.is_allowed(f"admin:{client_ip}", max_requests=20, window_seconds=60.0)
    elif path.startswith("/api/stream") or path.startswith("/api/audio-info"):
        allowed, retry = True, 0
    elif path.startswith("/api/search") or path.startswith("/api/suggestions"):
        allowed, retry = RATE_LIMITER.is_allowed(f"search:{client_ip}", max_requests=120, window_seconds=60.0)
    elif path.startswith("/api/"):
        allowed, retry = RATE_LIMITER.is_allowed(f"api:{client_ip}", max_requests=240, window_seconds=60.0)
    else:
        allowed, retry = True, 0

    if not allowed:
        return JSONResponse(
            status_code=429,
            content={"error": "Rate limit exceeded. Please wait a moment and try again."},
            headers={"Retry-After": str(retry)}
        )

    start_time = time.time()
    response = await call_next(request)
    process_time = time.time() - start_time
    if process_time > 1.0 and not path.startswith("/api/stream"):
        safe_log(f"[Slow Request] {request.method} {path} took {process_time:.2f}s")

    # Inject standard security headers
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=()"

    if request.url.scheme == "https" or request.headers.get("x-forwarded-proto") == "https":
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains; preload"

    csp = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob: https:; "
        "media-src 'self' blob: data: https:; "
        "connect-src 'self' https:; "
        "worker-src 'self'; "
        "manifest-src 'self'; "
        "object-src 'none'; "
        "frame-ancestors 'none'; "
        "base-uri 'self';"
    )
    response.headers["Content-Security-Policy"] = csp
    return response

from requests.adapters import HTTPAdapter

# Connection-pooled HTTP session for high-concurrency low-latency audio streaming
STREAM_SESSION = requests.Session()
_adapter = HTTPAdapter(pool_connections=50, pool_maxsize=50, max_retries=1)
STREAM_SESSION.mount("https://", _adapter)
STREAM_SESSION.mount("http://", _adapter)
STREAM_SESSION.cookies.set("geo", "103.211.230.1%2CIN%2CTelangana%2CHyderabad%2C500028", domain=".jiosaavn.com")
STREAM_SESSION.cookies.set("DL", "english", domain=".jiosaavn.com")
STREAM_SESSION.cookies.set("mm_latlong", "17.3843%2C78.4583", domain=".jiosaavn.com")

# In-memory caches with bounded size to prevent memory leaks in 24/7 deployments
SEARCH_CACHE: Dict[str, Dict[str, Any]] = {}
AUDIO_URL_CACHE: Dict[str, Dict[str, Any]] = {}
CACHE_TTL = 3600        # 1 hour
AUDIO_CACHE_TTL = 1800  # 30 minutes (direct URL cache TTL)
MAX_CACHE_ENTRIES = 500
MAX_TITLE_MAP_ENTRIES = 2000

def trim_cache_if_needed(cache_dict: dict, max_size: int = 500):
    """Evicts oldest 20% of entries when cache exceeds capacity."""
    if len(cache_dict) > max_size:
        num_to_evict = max(1, max_size // 5)
        for k in list(cache_dict.keys())[:num_to_evict]:
            cache_dict.pop(k, None)

# ==============================================================================
# Comprehensive 7-Language Curated Music Catalog
# Covering Telugu, Hindi, English, Tamil, Punjabi, Malayalam, and Kannada
# ==============================================================================
CURATED_TRACKS: Dict[str, List[Dict[str, Any]]] = {
    "telugu": [
        {
            "id": "g44VQxMcFH4",
            "videoId": "g44VQxMcFH4",
            "title": "Fear Song — Devara Part 1",
            "artist": "Anirudh Ravichander, NTR",
            "duration": "2:46",
            "language": "telugu",
            "album": "Devara",
            "thumbnail": "https://i.ytimg.com/vi/g44VQxMcFH4/hqdefault.jpg"
        },
        {
            "id": "_0ak7rWPlmU",
            "videoId": "_0ak7rWPlmU",
            "title": "Chuttamalle — Devara Part 1",
            "artist": "Shilpa Rao, Anirudh Ravichander",
            "duration": "3:37",
            "language": "telugu",
            "album": "Devara",
            "thumbnail": "https://i.ytimg.com/vi/_0ak7rWPlmU/hqdefault.jpg"
        },
        {
            "id": "ybBg6V6ZErc",
            "videoId": "ybBg6V6ZErc",
            "title": "Samajavaragamana — Ala Vaikunthapurramuloo",
            "artist": "Sid Sriram, Thaman S",
            "duration": "4:34",
            "language": "telugu",
            "album": "Ala Vaikunthapurramuloo",
            "thumbnail": "https://i.ytimg.com/vi/ybBg6V6ZErc/hqdefault.jpg"
        },
        {
            "id": "2mDCVzruYzQ",
            "videoId": "2mDCVzruYzQ",
            "title": "Butta Bomma — Ala Vaikunthapurramuloo",
            "artist": "Armaan Malik, Thaman S",
            "duration": "3:18",
            "language": "telugu",
            "album": "Ala Vaikunthapurramuloo",
            "thumbnail": "https://i.ytimg.com/vi/2mDCVzruYzQ/hqdefault.jpg"
        },
        {
            "id": "-GydnFPTgus",
            "videoId": "-GydnFPTgus",
            "title": "Vellipomaake — Sahasam Swasaga Sagipo",
            "artist": "Sid Sriram, A.R. Rahman, ADK",
            "duration": "5:20",
            "language": "telugu",
            "album": "Sahasam Swasaga Sagipo",
            "thumbnail": "https://c.saavncdn.com/996/Saahasam-Swaasaga-Saagipo-Telugu-2016-500x500.jpg"
        },
        {
            "id": "VQTx4eswiFY",
            "videoId": "VQTx4eswiFY",
            "title": "Mella Mellagaa — ABCD",
            "artist": "Sid Sriram, Aditi Bhavaraju, Judah Sandhy",
            "duration": "4:09",
            "language": "telugu",
            "album": "ABCD",
            "thumbnail": "https://c.saavncdn.com/209/ABCD-American-Born-Confused-Desi-Telugu-2019-20190509174026-500x500.jpg"
        },
        {
            "id": "AmGn686QCI0",
            "videoId": "AmGn686QCI0",
            "title": "Hey Idi Nenena — Solo Brathuke So Better",
            "artist": "Sid Sriram, Thaman S, Raghuram Dronavajjala",
            "duration": "4:14",
            "language": "telugu",
            "album": "Solo Brathuke So Better",
            "thumbnail": "https://c.saavncdn.com/197/Solo-Brathuke-So-Better-Telugu-2020-20201211092930-500x500.jpg"
        },
        {
            "id": "EdvydlHCViY",
            "videoId": "EdvydlHCViY",
            "title": "Pushpa Pushpa — Pushpa 2 The Rule",
            "artist": "Devi Sri Prasad, Allu Arjun",
            "duration": "4:16",
            "language": "telugu",
            "album": "Pushpa 2",
            "thumbnail": "https://i.ytimg.com/vi/EdvydlHCViY/hqdefault.jpg"
        },
        {
            "id": "LH6c2bTM8p0",
            "videoId": "LH6c2bTM8p0",
            "title": "Sooseki (The Couple Song) — Pushpa 2",
            "artist": "Shreya Ghoshal, Devi Sri Prasad",
            "duration": "4:20",
            "language": "telugu",
            "album": "Pushpa 2",
            "thumbnail": "https://i.ytimg.com/vi/LH6c2bTM8p0/hqdefault.jpg"
        },
        {
            "id": "4_eEgJhsBMo",
            "videoId": "4_eEgJhsBMo",
            "title": "Naatu Naatu — RRR",
            "artist": "Rahul Sipligunj, Kaala Bhairava, MM Keeravani",
            "duration": "3:34",
            "language": "telugu",
            "album": "RRR",
            "thumbnail": "https://i.ytimg.com/vi/4_eEgJhsBMo/hqdefault.jpg"
        },
        {
            "id": "LPeZOE8ZIHI",
            "videoId": "LPeZOE8ZIHI",
            "title": "Kurchi Madathapetti — Guntur Kaaram",
            "artist": "Sahithi Chaganti, Sri Krishna, Thaman S",
            "duration": "3:36",
            "language": "telugu",
            "album": "Guntur Kaaram",
            "thumbnail": "https://i.ytimg.com/vi/LPeZOE8ZIHI/hqdefault.jpg"
        },
        {
            "id": "dOKQeqGNJwY",
            "videoId": "dOKQeqGNJwY",
            "title": "Inthandham — Sita Ramam",
            "artist": "SPB Charan, Vishal Chandrashekhar",
            "duration": "3:39",
            "language": "telugu",
            "album": "Sita Ramam",
            "thumbnail": "https://i.ytimg.com/vi/dOKQeqGNJwY/hqdefault.jpg"
        },
        {
            "id": "gvyUuxdRdR4",
            "videoId": "gvyUuxdRdR4",
            "title": "Adiga Adiga — Ninnu Kori",
            "artist": "Sid Sriram, Gopi Sundar",
            "duration": "3:47",
            "language": "telugu",
            "album": "Ninnu Kori",
            "thumbnail": "https://i.ytimg.com/vi/gvyUuxdRdR4/hqdefault.jpg"
        }
    ],
    "hindi": [
        {
            "id": "BddP6PYo2gs",
            "videoId": "BddP6PYo2gs",
            "title": "Kesariya — Brahmāstra",
            "artist": "Arijit Singh, Pritam, Amitabh Bhattacharya",
            "duration": "4:28",
            "language": "hindi",
            "album": "Brahmāstra",
            "thumbnail": "https://i.ytimg.com/vi/BddP6PYo2gs/hqdefault.jpg"
        },
        {
            "id": "VAdGW7QDJiU",
            "videoId": "VAdGW7QDJiU",
            "title": "Chaleya — Jawan",
            "artist": "Arijit Singh, Shilpa Rao, Anirudh",
            "duration": "3:20",
            "language": "hindi",
            "album": "Jawan",
            "thumbnail": "https://i.ytimg.com/vi/VAdGW7QDJiU/hqdefault.jpg"
        },
        {
            "id": "RLzC55ai0eo",
            "videoId": "RLzC55ai0eo",
            "title": "Heeriye",
            "artist": "Jasleen Royal feat. Arijit Singh",
            "duration": "3:14",
            "language": "hindi",
            "album": "Heeriye Single",
            "thumbnail": "https://i.ytimg.com/vi/RLzC55ai0eo/hqdefault.jpg"
        },
        {
            "id": "Ax0G_P2dSBw",
            "videoId": "Ax0G_P2dSBw",
            "title": "Apna Bana Le — Bhediya",
            "artist": "Arijit Singh, Sachin-Jigar",
            "duration": "4:21",
            "language": "hindi",
            "album": "Bhediya",
            "thumbnail": "https://i.ytimg.com/vi/Ax0G_P2dSBw/hqdefault.jpg"
        },
        {
            "id": "gvyUuxdRdR4",
            "videoId": "gvyUuxdRdR4",
            "title": "Tum Hi Ho — Aashiqui 2",
            "artist": "Arijit Singh, Mithoon",
            "duration": "4:22",
            "language": "hindi",
            "album": "Aashiqui 2",
            "thumbnail": "https://i.ytimg.com/vi/gvyUuxdRdR4/hqdefault.jpg"
        },
        {
            "id": "V7LwfY5U5WI",
            "videoId": "V7LwfY5U5WI",
            "title": "Ranjha / Raataan Lambiyan — Shershaah",
            "artist": "B Praak, Jasleen Royal, Tanishk Bagchi",
            "duration": "3:50",
            "language": "hindi",
            "album": "Shershaah",
            "thumbnail": "https://i.ytimg.com/vi/V7LwfY5U5WI/hqdefault.jpg"
        },
        {
            "id": "kJQP7kiw5Fk",
            "videoId": "kJQP7kiw5Fk",
            "title": "Despacito (Hindi Tribute)",
            "artist": "Luis Fonsi, Daddy Yankee",
            "duration": "3:48",
            "language": "hindi",
            "album": "Global Hits",
            "thumbnail": "https://i.ytimg.com/vi/kJQP7kiw5Fk/hqdefault.jpg"
        }
    ],
    "english": [
        {
            "id": "4NRXx6U8ABQ",
            "videoId": "4NRXx6U8ABQ",
            "title": "Blinding Lights",
            "artist": "The Weeknd",
            "duration": "3:20",
            "language": "english",
            "album": "After Hours",
            "thumbnail": "https://i.ytimg.com/vi/4NRXx6U8ABQ/hqdefault.jpg"
        },
        {
            "id": "H5v3kku4y6Q",
            "videoId": "H5v3kku4y6Q",
            "title": "As It Was",
            "artist": "Harry Styles",
            "duration": "2:47",
            "language": "english",
            "album": "Harry's House",
            "thumbnail": "https://i.ytimg.com/vi/H5v3kku4y6Q/hqdefault.jpg"
        },
        {
            "id": "JGwWNGJdvx8",
            "videoId": "JGwWNGJdvx8",
            "title": "Shape of You",
            "artist": "Ed Sheeran",
            "duration": "3:53",
            "language": "english",
            "album": "÷ (Divide)",
            "thumbnail": "https://i.ytimg.com/vi/JGwWNGJdvx8/hqdefault.jpg"
        },
        {
            "id": "7wtfhZwyrcc",
            "videoId": "7wtfhZwyrcc",
            "title": "Believer",
            "artist": "Imagine Dragons",
            "duration": "3:24",
            "language": "english",
            "album": "Evolve",
            "thumbnail": "https://i.ytimg.com/vi/7wtfhZwyrcc/hqdefault.jpg"
        },
        {
            "id": "TUVcZfQe-Kw",
            "videoId": "TUVcZfQe-Kw",
            "title": "Levitating",
            "artist": "Dua Lipa",
            "duration": "3:23",
            "language": "english",
            "album": "Future Nostalgia",
            "thumbnail": "https://i.ytimg.com/vi/TUVcZfQe-Kw/hqdefault.jpg"
        },
        {
            "id": "eVli-tstM5E",
            "videoId": "eVli-tstM5E",
            "title": "Espresso",
            "artist": "Sabrina Carpenter",
            "duration": "2:55",
            "language": "english",
            "album": "Short n' Sweet",
            "thumbnail": "https://i.ytimg.com/vi/eVli-tstM5E/hqdefault.jpg"
        }
    ],
    "tamil": [
        {
            "id": "1F3hm6MfR1k",
            "videoId": "1F3hm6MfR1k",
            "title": "Hukum — Thalaivar Alappara (Jailer)",
            "artist": "Anirudh Ravichander, Super Subu",
            "duration": "3:27",
            "language": "tamil",
            "album": "Jailer",
            "thumbnail": "https://i.ytimg.com/vi/1F3hm6MfR1k/hqdefault.jpg"
        },
        {
            "id": "szvt1vD0Uug",
            "videoId": "szvt1vD0Uug",
            "title": "Naa Ready — Leo",
            "artist": "Thalapathy Vijay, Anirudh Ravichander, Asal Kolaar",
            "duration": "4:08",
            "language": "tamil",
            "album": "Leo",
            "thumbnail": "https://i.ytimg.com/vi/szvt1vD0Uug/hqdefault.jpg"
        },
        {
            "id": "KUN5Uf9mObQ",
            "videoId": "KUN5Uf9mObQ",
            "title": "Arabic Kuthu — Beast",
            "artist": "Anirudh Ravichander, Jonita Gandhi",
            "duration": "4:40",
            "language": "tamil",
            "album": "Beast",
            "thumbnail": "https://i.ytimg.com/vi/KUN5Uf9mObQ/hqdefault.jpg"
        },
        {
            "id": "eYq7WapuDLU",
            "videoId": "eYq7WapuDLU",
            "title": "Enjoy Enjaami",
            "artist": "Dhee ft. Arivu, Santhosh Narayanan",
            "duration": "4:13",
            "language": "tamil",
            "album": "Enjoy Enjaami",
            "thumbnail": "https://i.ytimg.com/vi/eYq7WapuDLU/hqdefault.jpg"
        },
        {
            "id": "x6Q7c9RyMzk",
            "videoId": "x6Q7c9RyMzk",
            "title": "Rowdy Baby — Maari 2",
            "artist": "Dhanush, Dhee, Yuvan Shankar Raja",
            "duration": "4:44",
            "language": "tamil",
            "album": "Maari 2",
            "thumbnail": "https://i.ytimg.com/vi/x6Q7c9RyMzk/hqdefault.jpg"
        }
    ],
    "punjabi": [
        {
            "id": "n_FCrCQ6-bA",
            "videoId": "n_FCrCQ6-bA",
            "title": "295 — Sidhu Moose Wala",
            "artist": "Sidhu Moose Wala, The Kidd",
            "duration": "4:30",
            "language": "punjabi",
            "album": "Moosetape",
            "thumbnail": "https://i.ytimg.com/vi/n_FCrCQ6-bA/hqdefault.jpg"
        },
        {
            "id": "VNs_cCtdbPc",
            "videoId": "VNs_cCtdbPc",
            "title": "Brown Munde",
            "artist": "AP Dhillon, Gurinder Gill, Shinda Kahlon",
            "duration": "4:28",
            "language": "punjabi",
            "album": "Brown Munde",
            "thumbnail": "https://i.ytimg.com/vi/VNs_cCtdbPc/hqdefault.jpg"
        },
        {
            "id": "vX2cDW8LUWk",
            "videoId": "vX2cDW8LUWk",
            "title": "Excuses",
            "artist": "AP Dhillon, Gurinder Gill, Intense",
            "duration": "2:56",
            "language": "punjabi",
            "album": "Excuses",
            "thumbnail": "https://i.ytimg.com/vi/vX2cDW8LUWk/hqdefault.jpg"
        },
        {
            "id": "5Eqb_-j3FDA",
            "videoId": "5Eqb_-j3FDA",
            "title": "Pasoori",
            "artist": "Ali Sethi, Shae Gill",
            "duration": "3:44",
            "language": "punjabi",
            "album": "Coke Studio Season 14",
            "thumbnail": "https://i.ytimg.com/vi/5Eqb_-j3FDA/hqdefault.jpg"
        },
        {
            "id": "cl0a3i2wFcc",
            "videoId": "cl0a3i2wFcc",
            "title": "Lover — Diljit Dosanjh",
            "artist": "Diljit Dosanjh, Intense",
            "duration": "3:12",
            "language": "punjabi",
            "album": "MoonChild Era",
            "thumbnail": "https://i.ytimg.com/vi/cl0a3i2wFcc/hqdefault.jpg"
        }
    ],
    "malayalam": [
        {
            "id": "tOM-nWPcR4U",
            "videoId": "tOM-nWPcR4U",
            "title": "Illuminati — Aavesham",
            "artist": "Sushin Shyam, Dabzee",
            "duration": "3:15",
            "language": "malayalam",
            "album": "Aavesham",
            "thumbnail": "https://i.ytimg.com/vi/tOM-nWPcR4U/hqdefault.jpg"
        },
        {
            "id": "_eWvDaztcjI",
            "videoId": "_eWvDaztcjI",
            "title": "Manavalan Thug — Thallumaala",
            "artist": "Dabzee, SA, Vishnu Vijay",
            "duration": "3:30",
            "language": "malayalam",
            "album": "Thallumaala",
            "thumbnail": "https://i.ytimg.com/vi/_eWvDaztcjI/hqdefault.jpg"
        },
        {
            "id": "k8NSnBnkFXM",
            "videoId": "k8NSnBnkFXM",
            "title": "Malare — Premam",
            "artist": "Vijay Yesudas, Rajesh Murugesan",
            "duration": "4:40",
            "language": "malayalam",
            "album": "Premam",
            "thumbnail": "https://i.ytimg.com/vi/k8NSnBnkFXM/hqdefault.jpg"
        },
        {
            "id": "epAFDEJImrU",
            "videoId": "epAFDEJImrU",
            "title": "Darshana — Hridayam",
            "artist": "Hesham Abdul Wahab, Darshana Rajendran",
            "duration": "3:52",
            "language": "malayalam",
            "album": "Hridayam",
            "thumbnail": "https://i.ytimg.com/vi/epAFDEJImrU/hqdefault.jpg"
        }
    ],
    "kannada": [
        {
            "id": "3XShkcOze3s",
            "videoId": "3XShkcOze3s",
            "title": "Singara Siriye — Kantara",
            "artist": "Vijay Prakash, Ananya Bhat, B. Ajaneesh Loknath",
            "duration": "4:42",
            "language": "kannada",
            "album": "Kantara",
            "thumbnail": "https://i.ytimg.com/vi/3XShkcOze3s/hqdefault.jpg"
        },
        {
            "id": "ixg5q75VsqI",
            "videoId": "ixg5q75VsqI",
            "title": "Ra Ra Rakkamma — Vikrant Rona",
            "artist": "Sunidhi Chauhan, Nakash Aziz, B. Ajaneesh Loknath",
            "duration": "3:40",
            "language": "kannada",
            "album": "Vikrant Rona",
            "thumbnail": "https://i.ytimg.com/vi/ixg5q75VsqI/hqdefault.jpg"
        },
        {
            "id": "gQXx1MhrQxE",
            "videoId": "gQXx1MhrQxE",
            "title": "Mehabooba — KGF Chapter 2",
            "artist": "Ananya Bhat, Ravi Basrur",
            "duration": "3:38",
            "language": "kannada",
            "album": "KGF Chapter 2",
            "thumbnail": "https://i.ytimg.com/vi/gQXx1MhrQxE/hqdefault.jpg"
        },
        {
            "id": "G_9IJlbCEs4",
            "videoId": "G_9IJlbCEs4",
            "title": "Dheera Dheera — KGF Chapter 1",
            "artist": "Ananya Bhat, Ravi Basrur",
            "duration": "3:42",
            "language": "kannada",
            "album": "KGF Chapter 1",
            "thumbnail": "https://i.ytimg.com/vi/G_9IJlbCEs4/hqdefault.jpg"
        }
    ]
}

# ==============================================================================
# Helper Functions: Duration Parsing, Title Sanitization & Validation
# ==============================================================================
def parse_duration_to_seconds(dur_str: Any) -> int:
    """Parses '3:45', '1:02:15', or integer to integer seconds."""
    if not dur_str:
        return 210
    if isinstance(dur_str, (int, float)):
        return int(dur_str)
    try:
        parts = [int(p) for p in str(dur_str).strip().split(':')]
        if len(parts) == 1:
            return parts[0]
        elif len(parts) == 2:
            return parts[0] * 60 + parts[1]
        elif len(parts) == 3:
            return parts[0] * 3600 + parts[1] * 60 + parts[2]
    except Exception:
        pass
    return 210

VIDEO_TITLE_MAP: Dict[str, str] = {}
VIDEO_INFO_MAP: Dict[str, Dict[str, Any]] = {}
for _lang, _track_list in CURATED_TRACKS.items():
    for _trk in _track_list:
        _tid = _trk.get("id") or _trk.get("videoId")
        if _tid:
            VIDEO_TITLE_MAP[_tid] = f"{_trk.get('title', '')} {_trk.get('artist', '')}".strip()
            VIDEO_INFO_MAP[_tid] = {
                "title": _trk.get("title", ""),
                "artist": _trk.get("artist", ""),
                "duration": parse_duration_to_seconds(_trk.get("duration")),
                "language": _lang
            }

CURATED_MAP_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "curated_stream_map.json")
CURATED_STREAM_MAP: Dict[str, Dict[str, Any]] = {}
if os.path.exists(CURATED_MAP_FILE):
    try:
        with open(CURATED_MAP_FILE, "r", encoding="utf-8") as _f:
            CURATED_STREAM_MAP = json.load(_f)
        safe_log(f"[CuratedMap] Loaded {len(CURATED_STREAM_MAP)} pre-resolved studio stream entries.")
    except Exception as _e:
        safe_log(f"[CuratedMap] Error reading stream map: {_e}")

KNOWN_LABEL_KEYWORDS = (
    't-series telugu', 't-series tamil', 't-series south', 't-series india', 't-series', 'tseries', 't series',
    'sony music south', 'sony music india', 'sony music telugu', 'sony music tamil', 'sony music', 'sonymusic',
    'zee music south', 'zee music telugu', 'zee music company', 'zee music india', 'zee music', 'zeemusic',
    'aditya music telugu', 'aditya music', 'adityamusic', 'aditya telugu',
    'saregama telugu', 'saregama south', 'saregama music', 'saregama',
    'lahari music', 'lahari t-series', 'lahari',
    'tips telugu', 'tips official', 'tips music', 'tips industries', 'tips',
    'think music india', 'think music', 'think indie collective', 'think indie',
    'yrf music', 'yrf', 'speed records', 'white hill music', 'white hill',
    'geetha arts', 'mythri movie makers', 'mythri', 'dvv entertainment', 'dvv',
    'haarika & hassine', 'harika', 'svcc', 'sithara entertainments', 'sithara',
    'annapurna studios', 'annapurna', 'lyca productions', 'lyca', 'sun pictures',
    'rajshri', 'times music', 'eros now', 'eros', 'pen movies', 'venus',
    'music company', 'official', 'vevo', 'lyrics', 'lyrical', 'records', 'entertainment',
    'films', 'channel', 'audio', 'topic', 'media', '7clouds', 'dan music', 'taz network',
    'pizzazz', 'shadow music', 'chill nation', 'desi music factory', 'dmk', 'speed audio',
    'mango music', 'madhura audio'
)

OFFICIAL_OWNER_LABELS = (
    't-series', 'tseries', 't series', 'sony music', 'sonymusic', 'zee music', 'zeemusic',
    'aditya music', 'adityamusic', 'saregama', 'lahari music', 'lahari', 'tips official',
    'tips music', 'tips industries', 'tips telugu', 'think music', 'yrf', 'yash raj',
    'speed records', 'white hill music', 'geetha arts', 'mythri movie makers',
    'dvv entertainment', 'haarika & hassine', 'sithara entertainments', 'annapurna studios',
    'lyca productions', 'sun pictures', 'rajshri', 'times music', 'eros now',
    'pen movies', 'venus', 'mango music', 'madhura audio', 'junglee music', 'hombale',
    'vyjayanthi', 'uv creations', 'ishtar music', 'desi music factory',
    'vevo', 'universal music', 'warner music', 'warner records', 'atlantic records',
    'republic records', 'columbia records', 'interscope', 'def jam', 'rca records',
    'capitol records', 'epic records', 'elektra', 'bmg'
)

UNOFFICIAL_TITLE_TOKEN_RE = re.compile(
    r'\b(sped\s*up|speed\s*up|speedup|nightcore|slowed|reverb|lofi|lo-fi|'
    r'8d|16d|bass\s*boosted|bassboost|karaoke|instrumental|tribute|mashup|medley|'
    r'tik\s*tok|tiktok|ringtone|whatsapp\s*status|status|fan\s*made|fanmade|fan\s*edit|'
    r'reaction|choreography|dance\s*cover|piano\s*cover|guitar\s*cover|violin\s*cover|'
    r'flute\s*cover|cover\s*version|covered\s*by|acoustic\s*cover|unplugged|chipmunk|'
    r'acapella|pitch\s*shifted|edits?|amv|live\s*concert|concert|cover|remix)\b',
    re.IGNORECASE
)

def is_unofficial_upload_title(title: str, query: str = "") -> bool:
    """Returns True if title indicates an unofficial edit, remix, cover, slowed/reverb, or status upload not requested in query."""
    if not title:
        return True
    q_low = (query or "").lower()
    for m in UNOFFICIAL_TITLE_TOKEN_RE.finditer(title):
        token = re.sub(r'\s+', ' ', m.group(1).lower()).strip()
        if token and token in q_low:
            continue
        return True
    return False

def is_official_youtube_owner(channel: Optional[str], owner_badges: Optional[List[str]] = None) -> bool:
    """Checks if a YouTube upload comes from an Official Artist Channel, Topic track, VEVO, or verified label."""
    if owner_badges:
        for style in owner_badges:
            s_up = (style or "").upper()
            if "VERIFIED_ARTIST" in s_up or "VERIFIED" in s_up:
                return True
    if not channel:
        return False
    ch_low = channel.lower().strip()
    if ch_low.endswith(" - topic") or "vevo" in ch_low:
        return True
    return any(lbl in ch_low for lbl in OFFICIAL_OWNER_LABELS)

def is_music_label_or_channel(name: Optional[str]) -> bool:
    """Checks if the given name is a YouTube music distribution channel or record label."""
    if not name:
        return False
    name_clean = name.lower().strip()
    return any(kw in name_clean for kw in KNOWN_LABEL_KEYWORDS)

def sanitize_search_query(query: str, artist: Optional[str] = None) -> str:
    """Strips label channel noise, format tags, and brackets for clean JioSaavn music resolution."""
    if not query:
        return ""
    q = query
    # Strip @ handles: @SaiAbhyankkar -> SaiAbhyankkar
    q = re.sub(r'@([a-zA-Z0-9_]+)', r'\1', q)
    # Remove bracketed and parenthesized tags: [8K], (Official Video), (Lyrics), (Music Video), etc.
    q = re.sub(r'[\(\[\{].*?[\)\]\}]', ' ', q)
    if artist:
        q = re.sub(re.escape(artist), ' ', q, flags=re.IGNORECASE)
    for kw in KNOWN_LABEL_KEYWORDS:
        q = re.sub(rf'\b{re.escape(kw)}\b', ' ', q, flags=re.IGNORECASE)
    # Strip orphaned label-related words and trailing noise
    q = re.sub(r'\b(8k|4k|hd|official|promo|teaser|trailer|video|audio|lyric|lyrics|lyrical|visualizer|remix|music\s*video)\b', ' ', q, flags=re.IGNORECASE)
    q = re.sub(r'\b(music|records|audio|channel|studios?|productions?|entertainment)\s+(india|south|global|world|regional|telugu|tamil|hindi|punjabi)\b', ' ', q, flags=re.IGNORECASE)
    q = re.sub(r'[-–—|:]+', ' ', q)
    q = re.sub(r'\s+', ' ', q).strip()
    return q

def clean_song_title(title: str) -> str:
    """Removes annoying marketing tags like (Official Video), [4K], cast lists, etc."""
    if not title:
        return "Unknown Title"
    
    # Strip @ from handles: @SaiAbhyankkar -> SaiAbhyankkar
    title = re.sub(r'@([a-zA-Z0-9_]+)', r'\1', title)

    # Handle pipe-separated YouTube titles: "Song | Movie | Cast" or "Movie | Song | Cast"
    if "|" in title:
        segments = [s.strip() for s in title.split("|") if s.strip()]
        if len(segments) >= 2:
            s0, s1 = segments[0], segments[1]
            is_s1_song = bool(re.search(r'\b(song|audio|video|lyric|lyrics|lyrical|track)\b', s1, re.I))
            is_s0_song = bool(re.search(r'\b(song|audio|video|lyric|lyrics|lyrical|track)\b', s0, re.I))
            if is_s1_song and not is_s0_song and '-' not in s0:
                title = f"{s0} - {s1}"
            else:
                title = s0
        elif segments:
            title = segments[0]

    # Remove all bracketed tags: (Official Video), (Music Video), [4K], (Lyrics), etc.
    title = re.sub(
        r'[\(\[\{][^\)\]\}]*?(video|audio|lyrics?|lyrical|4k|8k|hd|official|remix|teaser|trailer|promo|song|visualizer|album)[^\)\]\}]*?[\)\]\}]',
        '',
        title,
        flags=re.IGNORECASE
    )
    title = re.sub(r'[\(\[\{]\s*[\)\]\}]', '', title)

    # Clean orphaned format words
    title = re.sub(r'\b(video song|audio song|official video|music video|lyrical video|full video song|full video|full song)\b', '', title, flags=re.IGNORECASE)

    # Remove trailing/leading hyphens/pipes
    title = re.sub(r'[-–—|:]+\s*$', '', title).strip()
    title = re.sub(r'^\s*[-–—|:]+', '', title).strip()
    title = re.sub(r'\s+', ' ', title).strip()
    return title or "Unknown Song"

def is_valid_song_track(title: str, duration_str: str) -> bool:
    """Filters out multi-hour jukeboxes, 1-hour loops, full albums, and trailers."""
    t_lower = title.lower()
    disallowed = [
        "jukebox", "audio jukebox", "full album", "non stop", "nonstop",
        "compilation", "all songs", "1 hour", "2 hour", "3 hour", "mega mix",
        "mashup 2024", "trailer", "teaser", "dialogue promo", "dialogue clip",
        "movie dialogue", "attitude scene", "fight scene", "movie scene",
        "sped up", "speed up", "speedup", "nightcore", "slowed", "chipmunk",
        "pitch shifted", "ringtone", "status video", "whatsapp status"
    ]
    if any(d in t_lower for d in disallowed):
        return False
    
    sec = parse_duration_to_seconds(duration_str)
    # Accept individual tracks between 50 seconds and 8 minutes (480s)
    if sec < 50 or sec > 480:
        return False
    
    return True

STUDIO_ALBUM_RULES: List[Tuple[Any, str, str, str]] = [
    (re.compile(r's[aã][ou]?\s*paulo', re.I), "Hurry Up Tomorrow", "São Paulo (feat. Anitta)", "The Weeknd, Anitta"),
    (re.compile(r'\btimeless\b', re.I), "Hurry Up Tomorrow", "Timeless (feat. Playboi Carti)", "The Weeknd, Playboi Carti"),
    (re.compile(r'dancing in the flames', re.I), "Hurry Up Tomorrow", "Dancing in the Flames", "The Weeknd"),
    (re.compile(r'\bstarboy\b', re.I), "Starboy", "Starboy (feat. Daft Punk)", "The Weeknd, Daft Punk"),
    (re.compile(r'\bblinding lights\b', re.I), "After Hours", "Blinding Lights", "The Weeknd"),
    (re.compile(r'\bafter hours\b', re.I), "After Hours", "After Hours", "The Weeknd"),
    (re.compile(r'\bsave your tears\b', re.I), "After Hours", "Save Your Tears", "The Weeknd"),
    (re.compile(r'\bin your eyes\b', re.I), "After Hours", "In Your Eyes", "The Weeknd"),
    (re.compile(r'\bcall out my name\b', re.I), "My Dear Melancholy,", "Call Out My Name", "The Weeknd"),
    (re.compile(r'\bdie for you\b', re.I), "Starboy", "Die For You", "The Weeknd"),
    (re.compile(r'\bthe hills\b', re.I), "Beauty Behind the Madness", "The Hills", "The Weeknd"),
    (re.compile(r'\bcan[\'’]?t feel my face\b', re.I), "Beauty Behind the Madness", "Can't Feel My Face", "The Weeknd"),
    (re.compile(r'\bi feel it coming\b', re.I), "Starboy", "I Feel It Coming (feat. Daft Punk)", "The Weeknd, Daft Punk"),
    (re.compile(r'\bout of time\b', re.I), "Dawn FM", "Out of Time", "The Weeknd"),
    (re.compile(r'\btake my breath\b', re.I), "Dawn FM", "Take My Breath", "The Weeknd"),
    (re.compile(r'\bparo\b', re.I), "Paro", "Paro", "Aditya Rikhari, UNPLG'd"),
    (re.compile(r'\bloser\b', re.I), "Currents", "Loser", "Tame Impala"),
    (re.compile(r'\bfreaked out\b', re.I), "FREAKED OUT", "FREAKED OUT", "Fat Papi, prodshushy"),
]

def resolve_studio_album(title: str, artist: str = "") -> Tuple[str, str, str]:
    """Resolves authentic studio album, cleaned title, and artist."""
    for pattern, album, clean_title, clean_artist in STUDIO_ALBUM_RULES:
        if pattern.search(title) or pattern.search(artist):
            return album, clean_title, clean_artist
    clean_alb = re.sub(r'[\(\[](live.*?|official.*?|music video)[\)\]]', '', title, flags=re.I).strip()
    if ' - ' in clean_alb:
        parts = clean_alb.split(' - ')
        clean_alb = parts[1].strip()
    elif ' — ' in clean_alb:
        clean_alb = clean_alb.split(' — ')[1].strip()
    return clean_alb or "Single", title, artist

# ==============================================================================
# Async YouTube Scraper with Fallbacks and Concurrency
# ==============================================================================
async def async_search_saavn_catalog(query: str, max_results: int = 10) -> List[Dict[str, Any]]:
    """Queries official licensed music catalog via JioSaavn search API (no fan edits or unofficial uploads)."""
    clean_q = (query or "").strip()
    if not clean_q:
        return []
    cache_key = f"saavn_search:{clean_q.lower()}:{max_results}"
    if cache_key in SEARCH_CACHE:
        item = SEARCH_CACHE[cache_key]
        if time.time() - item["timestamp"] < CACHE_TTL:
            return item["data"]

    encoded = urllib.parse.quote(clean_q)
    url = (
        f"https://www.jiosaavn.com/api.php?__call=search.getResults&_marker=0"
        f"&q={encoded}&ctx=android&_format=json&p=1&n={max_results * 2}&geo=in&country=in&cc=in"
    )
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        "Referer": "https://www.jiosaavn.com/",
    }
    q_low = clean_q.lower()
    disqualified = [kw for kw in DISQUALIFIED_SAAVN_KEYWORDS if kw not in q_low]
    results: List[Dict[str, Any]] = []

    try:
        async with httpx.AsyncClient(headers=headers, timeout=4.5, follow_redirects=True) as client:
            resp = await client.get(url)
            if resp.status_code != 200:
                return []
            raw_text = resp.text.strip()
            brace_idx = raw_text.find("{")
            if brace_idx > 0:
                raw_text = raw_text[brace_idx:]
            data = json.loads(raw_text)

        for s in data.get("results", []):
            pid = str(s.get("id") or "").strip()
            raw_title = html_lib.unescape(str(s.get("song") or s.get("title") or "")).strip()
            if not pid or not raw_title:
                continue

            more_info = s.get("more_info") or {}
            artist_map = (more_info.get("artistMap") or {}) if isinstance(more_info, dict) else {}
            primary_artists = artist_map.get("primary_artists") or []
            artist_names = [html_lib.unescape(a.get("name", "")).strip() for a in primary_artists if isinstance(a, dict) and a.get("name")]
            raw_artist = ", ".join(artist_names) or html_lib.unescape(str(s.get("primary_artists") or s.get("singers") or "")).strip() or "Swarify Artist"
            raw_album = html_lib.unescape(str(s.get("album") or (more_info.get("album") if isinstance(more_info, dict) else "") or "Single")).strip()

            combined_low = f"{raw_title} {raw_album} {raw_artist}".lower()
            if any(bad in combined_low for bad in disqualified):
                continue
            if any(bad in raw_artist.lower() for bad in COVER_ARTIST_BLACKLIST):
                continue
            if is_unofficial_upload_title(raw_title, clean_q):
                continue

            try:
                dur_sec = int(s.get("duration") or 0)
            except Exception:
                dur_sec = 0
            if dur_sec and (dur_sec < 50 or dur_sec > 480):
                continue
            dur_str = f"{dur_sec // 60}:{dur_sec % 60:02d}" if dur_sec > 0 else "3:30"

            thumb = str(s.get("image") or "").replace("http://", "https://")
            thumb = re.sub(r'-(?:50x50|150x150)\.', '-500x500.', thumb)
            if not thumb:
                continue

            lang = str(s.get("language") or "catalog").lower().strip()
            sid = f"saavn_{pid}"
            trim_cache_if_needed(VIDEO_TITLE_MAP, max_size=MAX_TITLE_MAP_ENTRIES)
            VIDEO_TITLE_MAP[sid] = f"{raw_title} {raw_artist}".strip()

            results.append({
                "id": sid,
                "videoId": sid,
                "title": raw_title,
                "artist": raw_artist,
                "album": raw_album,
                "duration": dur_str,
                "language": lang,
                "thumbnail": thumb,
                "official": True,
                "source": "saavn"
            })
            if len(results) >= max_results:
                break
    except Exception as e:
        safe_log(f"Saavn catalog search notice for '{clean_q}': {e}")

    if results:
        trim_cache_if_needed(SEARCH_CACHE, max_size=MAX_CACHE_ENTRIES)
        SEARCH_CACHE[cache_key] = {"timestamp": time.time(), "data": results}
    return results

async def async_search_youtube(
    query: str,
    max_results: int = 10,
    language_hint: str = "mix",
    filter_long: bool = True,
    official_only: bool = False
) -> List[Dict[str, Any]]:
    """High-speed asynchronous YouTube search scraper with regex fallbacks and caching."""
    cache_key = f"search:{query.strip().lower()}:official={int(official_only)}"
    if cache_key in SEARCH_CACHE:
        item = SEARCH_CACHE[cache_key]
        if time.time() - item["timestamp"] < CACHE_TTL:
            return item["data"]

    encoded = urllib.parse.quote(query)
    url = f"https://www.youtube.com/results?search_query={encoded}&sp=EgIQAQ%253D%253D"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
        "Accept-Language": "en-US,en;q=0.9",
    }

    results: List[Dict[str, Any]] = []

    try:
        async with httpx.AsyncClient(headers=headers, timeout=5.5, follow_redirects=True) as client:
            resp = await client.get(url)
            html = resp.text

        # Try multiple patterns for ytInitialData
        match = re.search(r'ytInitialData\s*=\s*({.+?});(?:</script>|var\s)', html)
        if not match:
            match = re.search(r'ytInitialData\s*=\s*({.+?});', html)

        if match:
            try:
                data = json.loads(match.group(1))
            except Exception:
                # Handle possible truncation in regex capture
                raw_json = match.group(1)
                last_brace = raw_json.rfind('}')
                if last_brace != -1:
                    data = json.loads(raw_json[:last_brace + 1])
                else:
                    data = {}

            contents = (
                data.get("contents", {})
                .get("twoColumnSearchResultsRenderer", {})
                .get("primaryContents", {})
                .get("sectionListRenderer", {})
                .get("contents", [])
            )

            seen_titles = set()
            for section in contents:
                items = section.get("itemSectionRenderer", {}).get("contents", [])
                for item in items:
                    if "videoRenderer" in item:
                        vr = item["videoRenderer"]
                        vid_id = vr.get("videoId")
                        raw_title = vr.get("title", {}).get("runs", [{}])[0].get("text", "")
                        channel = vr.get("ownerText", {}).get("runs", [{}])[0].get("text", "Official Audio")
                        duration = vr.get("lengthText", {}).get("simpleText", "3:30")
                        badge_styles = [
                            b.get("metadataBadgeRenderer", {}).get("style", "")
                            for b in (vr.get("ownerBadges") or [])
                            if isinstance(b, dict)
                        ]

                        if vid_id and raw_title:
                            if filter_long and not is_valid_song_track(raw_title, duration):
                                continue
                            if official_only:
                                if is_unofficial_upload_title(raw_title, query):
                                    continue
                                if not is_official_youtube_owner(channel, badge_styles):
                                    continue

                            clean_title = clean_song_title(raw_title)
                            album_name, final_title, final_artist = resolve_studio_album(clean_title, channel)
                            dedupe_k = re.sub(r'\W+', '', final_title.lower())
                            if official_only and dedupe_k and dedupe_k in seen_titles:
                                continue
                            if dedupe_k:
                                seen_titles.add(dedupe_k)

                            trim_cache_if_needed(VIDEO_TITLE_MAP, max_size=MAX_TITLE_MAP_ENTRIES)
                            if is_music_label_or_channel(final_artist):
                                VIDEO_TITLE_MAP[vid_id] = final_title
                            else:
                                VIDEO_TITLE_MAP[vid_id] = f"{final_title} {final_artist}".strip()
                            results.append({
                                "id": vid_id,
                                "videoId": vid_id,
                                "title": final_title,
                                "artist": final_artist,
                                "album": album_name,
                                "duration": duration,
                                "language": language_hint,
                                "thumbnail": f"https://i.ytimg.com/vi/{vid_id}/hqdefault.jpg",
                                "official": is_official_youtube_owner(channel, badge_styles),
                                "source": "youtube_official" if official_only else "youtube"
                            })
                            if len(results) >= max_results:
                                break
                if len(results) >= max_results:
                    break
    except Exception as e:
        safe_log(f"Async YouTube scrape notice for '{query}': {e}")

    if results:
        trim_cache_if_needed(SEARCH_CACHE, max_size=MAX_CACHE_ENTRIES)
        SEARCH_CACHE[cache_key] = {"timestamp": time.time(), "data": results}
    return results

def search_youtube(query: str, max_results: int = 10) -> List[Dict[str, Any]]:
    """Synchronous wrapper for search_youtube used by legacy synchronous endpoints."""
    cache_key = f"search:{query.strip().lower()}"
    if cache_key in SEARCH_CACHE:
        item = SEARCH_CACHE[cache_key]
        if time.time() - item["timestamp"] < CACHE_TTL:
            return item["data"]
    try:
        return asyncio.run(async_search_youtube(query, max_results=max_results))
    except Exception:
        return []

# ==============================================================================
# High-Fidelity Direct Audio Stream Resolution (JioSaavn CDN + yt-dlp Fallback)
# ==============================================================================
def unpad_pkcs5(data: bytes) -> bytes:
    pad_len = data[-1]
    if 1 <= pad_len <= 8:
        return data[:-pad_len]
    return data

def extract_clean_queries(title: str, artist: Optional[str] = None) -> List[str]:
    queries = []

    # If artist is a distribution label/channel, don't couple it to search queries
    if artist:
        artist = re.sub(r'\s+and\s+\d+\s+more\b', '', artist, flags=re.IGNORECASE).strip()
    real_artist = None if is_music_label_or_channel(artist) else artist

    # 1. Fully sanitized search query (strips label noise, 8K, lyrics, etc.)
    sanitized = sanitize_search_query(title, artist)
    if sanitized:
        queries.append(sanitized)
        if real_artist and real_artist.lower() not in sanitized.lower():
            queries.append(f"{sanitized} {real_artist}".strip())

    # 2. Standard bracketed tags strip
    cleaned = re.sub(
        r'[\(\[\{](Official\s*(Video|Audio|Music\s*Video|Lyrical|4K|HD|8K)?|Full\s*(Video|Song|Audio)|Video\s*Song|Lyrical\s*Video|Teaser|Trailer|Audio|Lyrics|Visualizer)[\)\]\}]',
        '',
        title,
        flags=re.IGNORECASE
    )
    cleaned = re.sub(r'\(.*?\)|\[.*?\]', '', cleaned)
    cleaned = re.sub(r'\s+', ' ', cleaned).strip()

    # Strip unbracketed marketing tags (e.g. "Vellipomaake Full Video Song" -> "Vellipomaake")
    unbracketed_clean = re.sub(
        r'\b(full\s*video\s*song|full\s*song|video\s*song|lyrical\s*song|lyric\s*video|music\s*video|official\s*video|audio\s*song|full|song|songs|video|audio)\b',
        ' ',
        cleaned,
        flags=re.IGNORECASE
    )
    unbracketed_clean = re.sub(r'[-–—|:]+', ' ', unbracketed_clean)
    unbracketed_clean = re.sub(r'\s+', ' ', unbracketed_clean).strip()
    if len(unbracketed_clean) > 2 and unbracketed_clean not in queries:
        queries.append(unbracketed_clean)
        if real_artist and real_artist.lower() not in unbracketed_clean.lower():
            queries.append(f"{unbracketed_clean} {real_artist}".strip())

    if '|' in cleaned:
        parts = [p.strip() for p in cleaned.split('|') if p.strip()]
        if len(parts) >= 2:
            p0 = sanitize_search_query(parts[0])
            p1 = sanitize_search_query(parts[1])
            if p0: queries.append(p0)
            if p0 and p1: queries.append(f"{p0} {p1}")
        elif parts:
            p0 = sanitize_search_query(parts[0])
            if p0: queries.append(p0)

    if '-' in cleaned or '—' in cleaned:
        sep = '—' if '—' in cleaned else '-'
        hparts = [p.strip() for p in cleaned.split(sep) if p.strip()]
        if len(hparts) >= 2:
            h0 = sanitize_search_query(hparts[0])
            h1 = sanitize_search_query(hparts[1])
            h0_spaced = re.sub(r'([a-z])([A-Z])', r'\1 \2', h0)
            h1_spaced = re.sub(r'([a-z])([A-Z])', r'\1 \2', h1)
            if h0 and h1:
                queries.append(f"{h0} {h1}")
                queries.append(f"{h1} {h0}")
                if h0_spaced != h0 or h1_spaced != h1:
                    queries.append(f"{h0_spaced} {h1_spaced}".strip())
                    queries.append(f"{h1_spaced} {h0_spaced}".strip())
            if h1 and len(h1) > 2:
                queries.append(h1)
                if h1_spaced != h1:
                    queries.append(h1_spaced)
            if h0 and len(h0) > 2:
                queries.append(h0)
                if h0_spaced != h0:
                    queries.append(h0_spaced)
    if re.search(r'\b(ft\.?|feat\.?|featuring)\b', cleaned, flags=re.IGNORECASE):
        base = re.split(r'\b(ft\.?|feat\.?|featuring)\b', cleaned, flags=re.IGNORECASE)[0].strip()
        if len(base) > 2:
            queries.append(base)
            san_base = sanitize_search_query(base)
            if san_base: queries.append(san_base)

    queries.append(cleaned)
    if real_artist:
        no_art = re.sub(re.escape(real_artist), '', cleaned, flags=re.IGNORECASE).strip()
        if len(no_art) > 2:
            queries.append(no_art)

    clean_qs = []
    for q in queries:
        # Strip leading/trailing punctuation including commas, colons, hyphens
        q_str = re.sub(r'^[,\s\-–—:]+|[,\s\-–—:]+$', '', q).strip()
        if len(q_str) > 2 and (not real_artist or q_str.lower() != real_artist.strip().lower()):
            clean_qs.append(q_str)

    return list(dict.fromkeys(clean_qs))

DISQUALIFIED_SAAVN_KEYWORDS = (
    'sped up', 'speed up', 'speedup', 'speed-up', 'fast version', 'fast ver', 'fast forward',
    'nightcore', 'slowed', 'reverb', 'cover', 'karaoke', 'instrumental', 'tribute', 'tribute to',
    'remix', 'mashup', 'tik tok', 'tiktok', 'ringtone', 'status', 'acoustic cover', 'chipmunk',
    'lofi flip', 'lo-fi flip', '8d audio', 'backing version', 'party tyme', 'dialogue', 'scene', 'clip'
)

COVER_ARTIST_BLACKLIST = (
    'i prevail', 'the piano guys', 'the piano bar', 'ronald meirs', 'halifa kiz',
    'joshua bibber', 'party tyme', 'sing2piano', 'acoustic paradise', 'karaoke',
    'tribute', 'tribute band', 'instrumental', 'cover band', 'sound-a-like'
)

def normalize_phonetic(w: str) -> str:
    """Normalizes transliterated Indian romanization variations (double consonants, vowel spellings, aspirated consonants)."""
    if not w:
        return ""
    w = w.lower().strip()
    # Collapse repeated consecutive consonants/vowels: e.g. vellipo -> velipo, aaraadhya -> aradhya
    w = re.sub(r'(.)\1+', r'\1', w)
    # Common transliteration suffix elongations: ey/ay/ai -> e, ee/ea -> i, oo/ou -> u
    w = re.sub(r'(ey|ay|ai)$', 'e', w)
    w = w.replace('aa', 'a').replace('ee', 'i').replace('oo', 'u')
    # Collapse aspirated consonant pairs common in Telugu/Tamil/Hindi Romanization (e.g. idhi -> idi, bharat -> barat)
    w = w.replace('dh', 'd').replace('th', 't').replace('bh', 'b').replace('kh', 'k').replace('gh', 'g').replace('ph', 'p')
    return w

def tokens_match_fuzzy(t1: str, t2: str) -> bool:
    """Matches two tokens accounting for substrings, collapsed transliterations, and edit similarity."""
    if not t1 or not t2:
        return False
    t1_low = t1.lower()
    t2_low = t2.lower()
    if t1_low == t2_low:
        return True
    if len(t1_low) >= 3 and len(t2_low) >= 3:
        if t1_low in t2_low or t2_low in t1_low:
            return True
    n1 = normalize_phonetic(t1_low)
    n2 = normalize_phonetic(t2_low)
    if n1 == n2:
        return True
    if len(n1) >= 3 and len(n2) >= 3:
        if n1 in n2 or n2 in n1:
            return True
        import difflib
        if difflib.SequenceMatcher(None, n1, n2).ratio() >= 0.75:
            return True
    return False

def resolve_saavn_stream(
    query: str,
    expected_duration: Optional[int] = None,
    expected_artist: Optional[str] = None,
    debug_logs: Optional[List[str]] = None
) -> Optional[Dict[str, Any]]:
    """
    Resolves high-quality direct audio stream (160kbps AAC / MP4) via JioSaavn CDN
    with strict validation against sped-up remixes, covers, wrong artists, and duration drift.
    """
    if not query or not query.strip():
        return None
    try:
        from Crypto.Cipher import DES
    except ImportError as ie:
        if debug_logs is not None:
            debug_logs.append(f"Crypto.Cipher ImportError: {ie}")
        return None

    # Ignore distribution channel / record label names for artist checks
    if is_music_label_or_channel(expected_artist):
        expected_artist = None

    queries_to_try = extract_clean_queries(query, artist=expected_artist)
    headers = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Referer': 'https://www.jiosaavn.com/',
        'Cookie': 'geo=103.211.230.1%2CIN%2CTelangana%2CHyderabad%2C500028; DL=english; mm_latlong=17.3843%2C78.4583',
        'X-Forwarded-For': '103.211.230.1',
        'X-Real-IP': '103.211.230.1',
        'Client-IP': '103.211.230.1'
    }
    key = b'38346591'
    cipher = DES.new(key, DES.MODE_ECB)

    query_unspaced = re.sub(r'([a-z])([A-Z])', r'\1 \2', query)
    query_lower = query_unspaced.lower()
    disqualified = [kw for kw in DISQUALIFIED_SAAVN_KEYWORDS if kw not in query_lower]
    stop_words = {'from', 'part', 'the', 'and', 'full', 'song', 'audio', 'video', 'movie', 'official', 'lyric', 'lyrics'}
    q_meaningful_toks = [t for t in re.sub(r'[^\w\s]', '', query_lower, flags=re.UNICODE).split() if len(t) > 2 and t not in stop_words]
    GENERIC_MUSIC_WORDS = {
        'india', 'south', 'north', 'party', 'love', 'theme', 'song', 'audio',
        'video', 'movie', 'track', 'music', 'anthem', 'beat', 'remix', 'mix',
        'dandiya', 'dj', 'super', 'hit', 'full', 'from', 'part', 'the', 'and',
        'official', 'lyrics', 'lyric', 'version', 'special', 'original', 'indie',
        'single', 'soundtrack', 'ost', 'promo', 'teaser', 'trailer', 'melody'
    }
    distinctive_q_toks = [t for t in q_meaningful_toks if t not in GENERIC_MUSIC_WORDS and len(t) > 2]

    unmatched_artist_candidates: List[Dict[str, Any]] = []

    def verify_and_build_meta(song_obj, source_name="saavn") -> Optional[Dict[str, Any]]:
        enc_url = song_obj.get('encrypted_media_url')
        if not enc_url:
            return None
        try:
            dec = unpad_pkcs5(cipher.decrypt(base64.b64decode(enc_url))).decode('utf-8')
            url_160 = dec.replace('_96.mp4', '_160.mp4').replace('_320.mp4', '_160.mp4')
            head_resp = STREAM_SESSION.head(url_160, timeout=2.5)
            if head_resp.status_code == 200:
                filesize = None
                try:
                    filesize = int(head_resp.headers.get("Content-Length", 0))
                except Exception:
                    pass
                duration = int(song_obj.get('duration') or 0) or None
                safe_log(f"[Saavn Stream Validated ({source_name})] song='{song_obj.get('song')}' artist='{song_obj.get('primary_artists')}' dur={duration} size={filesize}")
                return {
                    "url": url_160,
                    "headers": {},
                    "format_id": "saavn-160k",
                    "content_type": "audio/mp4",
                    "duration": duration,
                    "filesize": filesize,
                    "ext": "mp4",
                    "vcodec": "none",
                    "acodec": "aac",
                    "source": "saavn",
                    "timestamp": time.time()
                }
        except Exception:
            pass
        return None

    def validate_candidate(song_obj) -> Tuple[bool, bool]:
        """Validates candidate against disqualifiers, duration, and meaningful title words. Returns (is_valid, matches_artist)."""
        song_title = (song_obj.get('song') or '').strip().lower()
        song_artist = f"{song_obj.get('primary_artists') or ''} {song_obj.get('singers') or ''} {song_obj.get('music') or ''} {song_obj.get('starring') or ''}".strip().lower()
        song_album = (song_obj.get('album') or '').strip().lower()
        song_dur = int(song_obj.get('duration') or 0)

        # 1. Reject sped up, slowed, covers, remixes, dialogue, backing versions across title, album, artist
        for kw in disqualified:
            if kw in song_title or kw in song_album or kw in song_artist:
                return False, False

        # Reject known cover / soundalike / tribute artists
        for black_artist in COVER_ARTIST_BLACKLIST:
            if black_artist in song_artist:
                return False, False

        # 2. Distinctive query token check (reject candidates that only match generic words like 'india' or 'song')
        clean_combined_meta = f"{song_title} {song_artist} {song_album}"
        if distinctive_q_toks:
            has_distinctive = any(
                (dt in clean_combined_meta or any(tokens_match_fuzzy(dt, ct) for ct in clean_combined_meta.split()))
                for dt in distinctive_q_toks
            )
            if not has_distinctive:
                return False, False

        # 3. Artist compatibility check
        matches_artist = False
        if expected_artist:
            exp_artist_clean = expected_artist.lower().strip()
            if exp_artist_clean in song_artist or song_artist in exp_artist_clean:
                matches_artist = True
            else:
                exp_tokens = [tok for tok in exp_artist_clean.split() if len(tok) > 2 and tok not in GENERIC_MUSIC_WORDS]
                if exp_tokens and any(tok in song_artist for tok in exp_tokens):
                    matches_artist = True
        elif any(
            (t in song_artist or any((st in t or t in st or tokens_match_fuzzy(t, st)) for st in song_artist.split() if len(st) > 2 and st not in GENERIC_MUSIC_WORDS))
            for t in distinctive_q_toks
        ):
            matches_artist = True

        # 4. Title match check
        song_title_core = re.sub(r'[\(\[\{]\s*from\s+.*?[\)\]\}]', '', song_title, flags=re.IGNORECASE).strip()
        clean_title_toks = [t for t in re.sub(r'[^\w\s]', '', song_title_core or song_title, flags=re.UNICODE).split() if len(t) > 2 and t not in stop_words]
        distinctive_title_toks = [t for t in clean_title_toks if t not in GENERIC_MUSIC_WORDS]
        is_title_in_query = bool(
            (song_title_core and len(song_title_core) > 2 and (song_title_core in query_lower or query_lower in song_title_core or tokens_match_fuzzy(song_title_core, query_lower))) or
            (song_title and len(song_title) > 2 and (song_title in query_lower or query_lower in song_title or tokens_match_fuzzy(song_title, query_lower)))
        )

        matches_title = False
        if is_title_in_query:
            matches_title = True
        elif distinctive_q_toks and distinctive_title_toks:
            cand_tokens_in_q = any(tokens_match_fuzzy(tt, qt) for tt in distinctive_title_toks for qt in distinctive_q_toks)
            q_tokens_in_cand = any(tokens_match_fuzzy(qt, tt) for qt in distinctive_q_toks for tt in distinctive_title_toks)
            matches_title = cand_tokens_in_q and q_tokens_in_cand
        elif distinctive_title_toks:
            matches_title = any(
                (tt in query_lower or any(tokens_match_fuzzy(tt, qt) for qt in q_meaningful_toks))
                for tt in distinctive_title_toks
            )

        if not matches_title:
            return False, False

        # 5. Duration check:
        # If BOTH title & artist match, allow up to +-120s for music video intro/outro sketches & dialogues
        # If artist matches, allow +-75s
        # If artist is unknown / record label:
        #   - if title has all distinctive tokens (full match), allow up to +-55s
        #   - if title only has partial match, allow strict +-25s
        # If artist is explicitly specified but does not match, strict +-35s
        all_q_tokens_matched = (
            len(distinctive_q_toks) > 0 and
            all(any(tokens_match_fuzzy(qt, tt) for tt in distinctive_title_toks) for qt in distinctive_q_toks)
        )
        if matches_title and matches_artist:
            max_dur_tol = 120
        elif matches_artist:
            max_dur_tol = 75
        elif not expected_artist:
            max_dur_tol = 55 if all_q_tokens_matched else 25
        else:
            max_dur_tol = 35

        if expected_duration and expected_duration > 30 and song_dur > 0:
            if abs(song_dur - expected_duration) > max_dur_tol:
                return False, False

        return True, matches_artist

    for q in queries_to_try:
        encoded = urllib.parse.quote(q)
        if debug_logs is not None:
            debug_logs.append(f"trying q='{q}'")

        # 1. First attempt: canonical autocomplete + song.getDetails with Indian geo params
        try:
            ac_url = f'https://www.jiosaavn.com/api.php?__call=autocomplete.get&_marker=0&query={encoded}&ctx=android&_format=json&geo=in&country=in&cc=in'
            ac_resp = STREAM_SESSION.get(ac_url, headers=headers, timeout=2.5)
            if debug_logs is not None:
                debug_logs.append(f"autocomplete status={ac_resp.status_code}")
            if ac_resp.status_code == 200:
                ac_songs = ac_resp.json().get('songs', {}).get('data', [])
                pids = [s.get('id') for s in ac_songs[:6] if s.get('id')]
                if pids:
                    pid_str = ','.join(pids)
                    det_url = f'https://www.jiosaavn.com/api.php?__call=song.getDetails&pids={pid_str}&_format=json&geo=in&country=in&cc=in'
                    det_resp = STREAM_SESSION.get(det_url, headers=headers, timeout=2.5)
                    if debug_logs is not None:
                        debug_logs.append(f"getDetails status={det_resp.status_code}")
                    if det_resp.status_code == 200:
                        det_data = det_resp.json()
                        ac_results = [det_data[pid] for pid in pids if pid in det_data]
                        for song in ac_results:
                            is_valid, matches_art = validate_candidate(song)
                            if not is_valid:
                                continue
                            if not matches_art:
                                unmatched_artist_candidates.append(song)
                                continue
                            meta = verify_and_build_meta(song, "Autocomplete")
                            if meta:
                                return meta
        except Exception as acex:
            if debug_logs is not None:
                debug_logs.append(f"ac loop ex={acex}")

        # 2. Second attempt: search.getResults across android and web contexts
        for ctx in ('android', 'web6dot0'):
            try:
                url = f'https://www.jiosaavn.com/api.php?__call=search.getResults&_marker=0&q={encoded}&ctx={ctx}&_format=json&p=1&n=10&geo=in&country=in&cc=in'
                resp = STREAM_SESSION.get(url, headers=headers, timeout=3.0)
                if resp.status_code != 200:
                    continue
                data = resp.json()
                results = data.get('results', [])
                if not results:
                    continue

                for song in results:
                    is_valid, matches_art = validate_candidate(song)
                    if not is_valid:
                        continue
                    if not matches_art:
                        unmatched_artist_candidates.append(song)
                        continue
                    meta = verify_and_build_meta(song, f"Search-{ctx}")
                    if meta:
                        return meta
            except Exception:
                continue

    # 3. Fallback: if no exact artist match found, use title-matched valid studio candidates
    if unmatched_artist_candidates:
        def candidate_rank(cand):
            clean_cand_title = (cand.get('song') or '').strip().lower()
            clean_cand_core = re.sub(r'[\(\[\{]\s*from\s+.*?[\)\]\}]', '', clean_cand_title, flags=re.IGNORECASE).strip()
            clean_cand_toks = [t for t in re.sub(r'[^\w\s]', '', clean_cand_core or clean_cand_title).split() if len(t) > 2 and t not in stop_words]
            distinctive_cand_toks = [t for t in clean_cand_toks if t not in GENERIC_MUSIC_WORDS]

            # 1. Title token match ratio (both query coverage and candidate title coverage)
            matched_q_count = sum(
                1 for qt in distinctive_q_toks
                if any(tokens_match_fuzzy(qt, ct) for ct in distinctive_cand_toks)
            ) if distinctive_q_toks else 1
            token_ratio = matched_q_count / len(distinctive_q_toks) if distinctive_q_toks else 1.0

            matched_cand_count = sum(
                1 for ct in distinctive_cand_toks
                if any(tokens_match_fuzzy(ct, qt) for qt in distinctive_q_toks)
            ) if distinctive_cand_toks else 1
            cand_ratio = matched_cand_count / len(distinctive_cand_toks) if distinctive_cand_toks else 1.0

            combined_token_score = round((token_ratio * 0.6) + (cand_ratio * 0.4), 2)

            # 2. String similarity ratio
            sim_ratio = max(
                difflib.SequenceMatcher(None, normalize_phonetic(clean_cand_title), normalize_phonetic(query_lower)).ratio(),
                difflib.SequenceMatcher(None, normalize_phonetic(clean_cand_core), normalize_phonetic(query_lower)).ratio()
            )

            # 3. Duration proximity tier
            dur = int(cand.get("duration") or 0)
            dur_diff = abs(dur - expected_duration) if (expected_duration and dur > 0) else 0
            if expected_duration and dur > 0:
                if dur_diff <= 15:
                    dur_tier = 4
                elif dur_diff <= 35:
                    dur_tier = 3
                elif dur_diff <= 55:
                    dur_tier = 2
                else:
                    dur_tier = 1
            else:
                dur_tier = 2

            try:
                pc = int(cand.get("play_count") or 0)
            except Exception:
                pc = 0

            return (combined_token_score, token_ratio, dur_tier, round(sim_ratio, 2), -dur_diff, pc)

        sorted_candidates = sorted(unmatched_artist_candidates, key=candidate_rank, reverse=True)
        safe_log(f"[Saavn Artist Fallback] Evaluating {len(sorted_candidates)} candidate songs (sorted by title match & duration)...")
        for candidate in sorted_candidates:
            meta = verify_and_build_meta(candidate, "Fallback-Candidate")
            if meta:
                return meta

    return None

AUDIO_FORMAT_SELECTOR = "140/251/bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio[acodec!=none][vcodec=none]/bestaudio"
YTDL_CLIENT_ARGS = {
    'youtube': {
        'player_client': ['visionos']
    }
}
COOKIE_FILE_PATH = os.path.join(os.path.dirname(__file__), "cookies.txt")
if not os.path.exists(COOKIE_FILE_PATH) and os.environ.get("YTDL_COOKIES"):
    try:
        with open(COOKIE_FILE_PATH, "w", encoding="utf-8") as cf:
            cf.write(os.environ["YTDL_COOKIES"])
    except Exception:
        pass

def get_audio_metadata(
    video_id: str,
    search_query_hint: Optional[str] = None,
    force_refresh: bool = False,
    expected_duration: Optional[int] = None,
    expected_artist: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """Extracts direct audio stream metadata with format fallback, caching, and diagnostics."""
    if not force_refresh and video_id in AUDIO_URL_CACHE:
        item = AUDIO_URL_CACHE[video_id]
        item_dur = int(item.get("duration") or 0)
        is_dur_mismatch = False
        if expected_duration and expected_duration > 60 and item_dur > 0:
            if abs(item_dur - expected_duration) > 75:
                is_dur_mismatch = True
        if not is_dur_mismatch and (time.time() - item["timestamp"] < AUDIO_CACHE_TTL):
            return item
        else:
            AUDIO_URL_CACHE.pop(video_id, None)

    if not force_refresh and video_id in CURATED_STREAM_MAP:
        curated_entry = dict(CURATED_STREAM_MAP[video_id])
        curated_entry["timestamp"] = time.time()
        curated_entry["headers"] = {}
        trim_cache_if_needed(AUDIO_URL_CACHE, max_size=MAX_CACHE_ENTRIES)
        AUDIO_URL_CACHE[video_id] = curated_entry
        safe_log(f"[Curated Fast-Path] video_id={video_id} resolved from pre-validated studio stream map.")
        return curated_entry

    curated_info = VIDEO_INFO_MAP.get(video_id)
    if curated_info:
        if not expected_duration:
            expected_duration = curated_info.get("duration")
        if not expected_artist:
            expected_artist = curated_info.get("artist")

    # 1. Primary: High-fidelity direct CDN resolution via JioSaavn (immune to bot checks)
    query_hint = (search_query_hint or "").strip()
    if not query_hint:
        query_hint = VIDEO_TITLE_MAP.get(video_id, "")
    if not query_hint and curated_info:
        query_hint = f"{curated_info.get('title', '')} {curated_info.get('artist', '')}".strip()

    if not query_hint:
        try:
            oembed_url = f"https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v={video_id}&format=json"
            oe_resp = STREAM_SESSION.get(oembed_url, timeout=2.5)
            if oe_resp.status_code == 200:
                oe_data = oe_resp.json()
                t = oe_data.get("title", "")
                a = oe_data.get("author_name", "")
                query_hint = f"{t} {a}".strip()
                if not expected_artist and a:
                    expected_artist = a
                if query_hint:
                    trim_cache_if_needed(VIDEO_TITLE_MAP, max_size=MAX_TITLE_MAP_ENTRIES)
                    VIDEO_TITLE_MAP[video_id] = query_hint
                    safe_log(f"[oEmbed Title Resolved] video_id={video_id} -> '{query_hint}'")
        except Exception:
            pass

    if query_hint:
        # Strip trailing 'and X more' noise from artist
        if expected_artist:
            expected_artist = re.sub(r'\s+and\s+\d+\s+more\b', '', expected_artist, flags=re.IGNORECASE).strip()
            # Ignore distribution channel / record label names for artist checks
            if is_music_label_or_channel(expected_artist):
                safe_log(f"[Stream Match] Ignoring label/channel '{expected_artist}' from expected_artist filter")
                expected_artist = None

        # Clean query hint from 'and X more' as well
        cleaned_hint_for_saavn = re.sub(r'\s+and\s+\d+\s+more\b', '', query_hint, flags=re.IGNORECASE).strip()

        # Try raw query_hint first so extract_clean_queries can use hyphens and separators
        saavn_meta = resolve_saavn_stream(
            cleaned_hint_for_saavn,
            expected_duration=expected_duration,
            expected_artist=expected_artist
        )
        if not saavn_meta:
            sanitized_hint = sanitize_search_query(cleaned_hint_for_saavn, expected_artist)
            if sanitized_hint and sanitized_hint != cleaned_hint_for_saavn:
                saavn_meta = resolve_saavn_stream(
                    sanitized_hint,
                    expected_duration=expected_duration,
                    expected_artist=expected_artist
                )

        if not saavn_meta and expected_artist:
            # Fallback attempt ignoring expected_artist (often inaccurate YouTube channel name)
            saavn_meta = resolve_saavn_stream(
                cleaned_hint_for_saavn,
                expected_duration=expected_duration,
                expected_artist=None
            )
            if not saavn_meta:
                sanitized_hint = sanitize_search_query(cleaned_hint_for_saavn, None)
                if sanitized_hint and sanitized_hint != cleaned_hint_for_saavn:
                    saavn_meta = resolve_saavn_stream(
                        sanitized_hint,
                        expected_duration=expected_duration,
                        expected_artist=None
                    )

        if saavn_meta:
            trim_cache_if_needed(AUDIO_URL_CACHE, max_size=MAX_CACHE_ENTRIES)
            AUDIO_URL_CACHE[video_id] = saavn_meta
            return saavn_meta

    # 2. Secondary: pure audio extraction with visionos/android clients
    actual_yt_id = video_id
    if (actual_yt_id.startswith("sp_") or len(actual_yt_id) != 11) and query_hint:
        try:
            yt_matches = search_youtube(query_hint, max_results=1)
            if yt_matches and yt_matches[0].get("id"):
                actual_yt_id = yt_matches[0]["id"]
                safe_log(f"[Spotify YouTube Fallback] Resolved {video_id} -> {actual_yt_id} ('{query_hint}')")
        except Exception as yt_err:
            safe_log(f"[Spotify YouTube Fallback Error] {yt_err}")

    if len(actual_yt_id) != 11:
        return None

    info = None
    primary_opts = {
        'format': AUDIO_FORMAT_SELECTOR,
        'quiet': True,
        'no_warnings': True,
        'skip_download': True,
        'noplaylist': True,
        'cachedir': False,
        'socket_timeout': 2,
        'extractor_retries': 0,
        'extractor_args': YTDL_CLIENT_ARGS,
    }
    try:
        with yt_dlp.YoutubeDL(primary_opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={actual_yt_id}", download=False)
    except Exception as e:
        safe_log(f"[yt-dlp primary failed] video_id={actual_yt_id}: {e}")
    finally:
        import gc; gc.collect()

    # Guard: verify pure audio (reject video streams which cause HTML5 <audio> to crash after 2-5s)
    if info and info.get("url"):
        vcodec = str(info.get("vcodec") or "none").lower()
        if vcodec != "none":
            safe_log(f"[Rejecting Video Stream] video_id={actual_yt_id} format={info.get('format_id')} vcodec={vcodec}")
            info = None

    # 3. Fallback: if throttled or primary yielded no direct URL, retry with fallback options
    if not info or not info.get("url"):
        safe_log(f"[yt-dlp fallback] attempting player_client fallback for video_id={actual_yt_id}")
        fallback_opts = {
            'format': AUDIO_FORMAT_SELECTOR,
            'quiet': True,
            'no_warnings': True,
            'skip_download': True,
            'noplaylist': True,
            'cachedir': False,
            'socket_timeout': 2,
            'extractor_retries': 0,
            'extractor_args': {'youtube': {'player_client': ['android', 'mweb']}},
        }
        try:
            with yt_dlp.YoutubeDL(fallback_opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/watch?v={actual_yt_id}", download=False)
                if info and info.get("url"):
                    vcodec = str(info.get("vcodec") or "none").lower()
                    if vcodec != "none":
                        safe_log(f"[Rejecting Video Stream in Fallback] video_id={actual_yt_id} format={info.get('format_id')} vcodec={vcodec}")
                        info = None
        except Exception as ex:
            safe_log(f"[yt-dlp multi-client failed] video_id={video_id}: {ex}")
        finally:
            import gc; gc.collect()

    if info and info.get("url"):
        ext = info.get("ext", "m4a")
        raw_acodec = str(info.get("acodec") or "").lower()
        content_type = "audio/webm" if (ext == "webm" or "opus" in raw_acodec) else "audio/mp4"
        meta = {
            "url": info["url"],
            "headers": info.get("http_headers") or {},
            "format_id": info.get("format_id", "unknown"),
            "content_type": content_type,
            "duration": info.get("duration"),
            "filesize": info.get("filesize") or info.get("filesize_approx"),
            "is_live": bool(info.get("is_live")),
            "ext": ext,
            "vcodec": info.get("vcodec"),
            "acodec": info.get("acodec"),
            "source": "youtube",
            "timestamp": time.time()
        }
        trim_cache_if_needed(AUDIO_URL_CACHE, max_size=MAX_CACHE_ENTRIES)
        AUDIO_URL_CACHE[video_id] = meta
        return meta

    # 4. Search fallback if specific video ID is completely blocked/unavailable
    try:
        fallback_query = query_hint or f"{video_id} audio song"
        search_opts = {
            'format': AUDIO_FORMAT_SELECTOR,
            'quiet': True,
            'no_warnings': True,
            'default_search': 'ytsearch1:',
            'skip_download': True,
            'noplaylist': True,
            'cachedir': False,
            'socket_timeout': 5,
            'extractor_retries': 0,
            'extractor_args': YTDL_CLIENT_ARGS,
        }
        with yt_dlp.YoutubeDL(search_opts) as ydl:
            res = ydl.extract_info(f"ytsearch1:{fallback_query}", download=False)
            if res and 'entries' in res and len(res['entries']) > 0:
                entry = res['entries'][0]
                url = entry.get('url')
                vcodec = str(entry.get("vcodec") or "none").lower()
                if url and vcodec == "none":
                    ext = entry.get("ext", "m4a")
                    raw_acodec = str(entry.get("acodec") or "").lower()
                    content_type = "audio/webm" if (ext == "webm" or "opus" in raw_acodec) else "audio/mp4"
                    meta = {
                        "url": url,
                        "headers": entry.get("http_headers") or {},
                        "format_id": entry.get("format_id", "unknown"),
                        "content_type": content_type,
                        "duration": entry.get("duration"),
                        "filesize": entry.get("filesize") or entry.get("filesize_approx"),
                        "is_live": bool(entry.get("is_live")),
                        "ext": ext,
                        "vcodec": entry.get("vcodec"),
                        "acodec": entry.get("acodec"),
                        "source": "youtube",
                        "timestamp": time.time()
                    }
                    AUDIO_URL_CACHE[video_id] = meta
                    return meta
                elif url:
                    safe_log(f"[Rejecting Search Video Stream] video_id={video_id} format={entry.get('format_id')} vcodec={vcodec}")
    except Exception as ex:
        safe_log(f"[yt-dlp search fallback failed] video_id={video_id}: {ex}")

    return None

def get_direct_audio_url(video_id: str, search_query_hint: Optional[str] = None) -> Optional[str]:
    """Returns direct audio stream URL with format fallback and caching."""
    meta = get_audio_metadata(video_id, search_query_hint)
    return meta["url"] if meta else None

# ==============================================================================
# Multi-Provider LLM Integration (OpenAI, Groq, Gemini)
# ==============================================================================
async def query_llm_for_playlist(
    prompt: str,
    languages: List[str],
    mood: str,
    era: str,
    count: int = 12
) -> Optional[List[Dict[str, str]]]:
    """Queries an LLM provider if an API key is available in environment."""
    openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
    groq_key = os.environ.get("GROQ_API_KEY", "").strip()
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()

    if not (openai_key or groq_key or gemini_key):
        return None

    lang_str = ", ".join(languages)
    system_prompt = (
        "You are an elite music DJ and playlist curator. You generate highly accurate, authentic playlists "
        "of REAL songs that were officially released. Output ONLY valid raw JSON array of objects without "
        "any markdown ticks or conversational text."
    )
    user_prompt = (
        f"Generate {count} real, popular songs matching:\n"
        f"- Languages: {lang_str}\n"
        f"- Mood/Vibe: {mood}\n"
        f"- Era: {era}\n"
        f"- Custom Request: {prompt or 'Top chartbusters'}\n\n"
        f"Distribute songs evenly across the requested languages.\n"
        f"Return ONLY a JSON array with this exact structure:\n"
        f'[{{"title": "Song Title", "artist": "Singer or Composer", "language": "{languages[0]}"}}]'
    )

    async with httpx.AsyncClient(timeout=7.0) as client:
        # 1. Try Groq (ultra-fast, generous free tier)
        if groq_key:
            try:
                resp = await client.post(
                    "https://api.groq.com/openai/v1/chat/completions",
                    headers={"Authorization": f"Bearer {groq_key}", "Content-Type": "application/json"},
                    json={
                        "model": "llama-3.1-8b-instant",
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt}
                        ],
                        "temperature": 0.5,
                        "max_tokens": 1000
                    }
                )
                if resp.status_code == 200:
                    raw_content = resp.json()["choices"][0]["message"]["content"].strip()
                    cleaned = re.sub(r'^```json\s*|^```\s*|```$', '', raw_content, flags=re.MULTILINE).strip()
                    parsed = json.loads(cleaned)
                    if isinstance(parsed, list) and len(parsed) > 0:
                        safe_log(f"[LLM] Groq curated {len(parsed)} tracks successfully.")
                        return parsed
            except Exception as e:
                safe_log(f"[LLM] Groq attempt note: {e}")

        # 2. Try OpenAI
        if openai_key:
            try:
                resp = await client.post(
                    "https://api.openai.com/v1/chat/completions",
                    headers={"Authorization": f"Bearer {openai_key}", "Content-Type": "application/json"},
                    json={
                        "model": "gpt-4o-mini",
                        "messages": [
                            {"role": "system", "content": system_prompt},
                            {"role": "user", "content": user_prompt}
                        ],
                        "temperature": 0.6,
                        "max_tokens": 1000
                    }
                )
                if resp.status_code == 200:
                    raw_content = resp.json()["choices"][0]["message"]["content"].strip()
                    cleaned = re.sub(r'^```json\s*|^```\s*|```$', '', raw_content, flags=re.MULTILINE).strip()
                    parsed = json.loads(cleaned)
                    if isinstance(parsed, list) and len(parsed) > 0:
                        safe_log(f"[LLM] OpenAI curated {len(parsed)} tracks successfully.")
                        return parsed
            except Exception as e:
                safe_log(f"[LLM] OpenAI attempt note: {e}")

        # 3. Try Gemini
        if gemini_key:
            try:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key={gemini_key}"
                resp = await client.post(
                    url,
                    headers={"Content-Type": "application/json"},
                    json={
                        "contents": [{"parts": [{"text": f"{system_prompt}\n\n{user_prompt}"}]}],
                        "generationConfig": {"temperature": 0.5, "maxOutputTokens": 1000}
                    }
                )
                if resp.status_code == 200:
                    raw_content = resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
                    cleaned = re.sub(r'^```json\s*|^```\s*|```$', '', raw_content, flags=re.MULTILINE).strip()
                    parsed = json.loads(cleaned)
                    if isinstance(parsed, list) and len(parsed) > 0:
                        safe_log(f"[LLM] Gemini curated {len(parsed)} tracks successfully.")
                        return parsed
            except Exception as e:
                safe_log(f"[LLM] Gemini attempt note: {e}")

    return None

# ==============================================================================
# Heuristic Multi-Language Music Generation Engine
# (Guarantees zero downtime, instant results, and high accuracy)
# ==============================================================================
MOOD_MAP: Dict[str, Dict[str, str]] = {
    "romantic": {"adj": "Soulful Love Melodies", "term": "love romantic melody songs"},
    "energetic": {"adj": "High Voltage Beats", "term": "fast gym workout bass dance songs"},
    "chill": {"adj": "Lo-Fi Calm Vibes", "term": "chill lofi relaxing acoustic songs"},
    "party": {"adj": "Club & Mass Bangers", "term": "party mass dance remix songs"},
    "late_night": {"adj": "Midnight Drive", "term": "late night highway drive car songs"},
    "sad": {"adj": "Heartbreak & Melancholy", "term": "sad heartbreak emotional acoustic songs"},
    "acoustic": {"adj": "Unplugged Strings", "term": "acoustic guitar unplugged live songs"},
    "devotional": {"adj": "Spiritual Peace", "term": "devotional morning peaceful prayer songs"}
}

ERA_MAP: Dict[str, str] = {
    "latest": "2023 2024 2025",
    "2010s": "2010s hits",
    "2000s": "2000s golden nostalgia",
    "90s": "90s evergreen classic",
    "all_time": "all time top blockbuster"
}

async def generate_ai_playlist_heuristic(
    languages: List[str],
    mood: str,
    era: str = "latest",
    prompt: str = "",
    count: int = 12
) -> Dict[str, Any]:
    """Asynchronously generates an intelligent multi-language playlist with 100% reliability."""
    clean_langs = [l.strip().lower() for l in languages if l.strip()]
    if not clean_langs:
        clean_langs = ["telugu"]

    mood_meta = MOOD_MAP.get(mood.lower(), {"adj": "Sonic Horizon", "term": "hit songs"})
    mood_label = mood_meta["adj"]
    era_term = ERA_MAP.get(era.lower(), "latest")

    # Construct engaging playlist title
    if len(clean_langs) == 1:
        lang_name = clean_langs[0].capitalize()
        if lang_name == "Telugu": lang_name = "Tollywood"
        elif lang_name == "Hindi": lang_name = "Bollywood"
        elif lang_name == "Tamil": lang_name = "Kollywood"
        title = f"{lang_name}: {mood_label}"
    elif len(clean_langs) == 2:
        title = f"{clean_langs[0].capitalize()} x {clean_langs[1].capitalize()}: {mood_label}"
    else:
        title = f"Multilingual {mood_label} Mix"

    desc = f"Handcrafted {mood} vibes in {', '.join([l.capitalize() for l in clean_langs])}."
    if prompt:
        desc += f" Inspired by: \"{prompt}\""

    tracks_per_lang = max(2, (count // len(clean_langs)) + 1)

    # Prepare concurrent search tasks
    tasks = []
    for lang in clean_langs:
        query_tokens = [lang]
        if prompt:
            # Add user guidance if present
            query_tokens.append(prompt)
        query_tokens.append(mood_meta["term"])
        query_tokens.append(era_term)
        search_query = " ".join(query_tokens)
        tasks.append(async_search_youtube(search_query, max_results=tracks_per_lang + 3, language_hint=lang))

    # Execute all language searches concurrently in parallel
    search_results_lists = await asyncio.gather(*tasks, return_exceptions=True)

    all_tracks: List[Dict[str, Any]] = []
    seen_ids = set()

    for idx, res in enumerate(search_results_lists):
        lang = clean_langs[idx] if idx < len(clean_langs) else "mix"
        if isinstance(res, list):
            for t in res:
                if t["id"] not in seen_ids:
                    seen_ids.add(t["id"])
                    t["language"] = lang
                    t["videoId"] = t["id"] # Standardize contract
                    all_tracks.append(t)

    # If search returned insufficient tracks, supplement seamlessly from curated catalogs
    if len(all_tracks) < count:
        for lang in clean_langs:
            for t in CURATED_TRACKS.get(lang, []):
                if t["id"] not in seen_ids:
                    seen_ids.add(t["id"])
                    t_copy = dict(t)
                    t_copy["videoId"] = t_copy["id"]
                    all_tracks.append(t_copy)

    # Interleave tracks across languages for smooth bilingual/multilingual variety
    interleaved: List[Dict[str, Any]] = []
    lang_buckets: Dict[str, List[Dict[str, Any]]] = {l: [] for l in clean_langs}
    for t in all_tracks:
        l = t.get("language", clean_langs[0])
        if l in lang_buckets:
            lang_buckets[l].append(t)
        else:
            lang_buckets[clean_langs[0]].append(t)

    max_bucket_size = max([len(b) for b in lang_buckets.values()] or [0])
    for i in range(max_bucket_size):
        for l in clean_langs:
            if i < len(lang_buckets[l]):
                interleaved.append(lang_buckets[l][i])

    final_tracks = interleaved[:count]
    if len(final_tracks) < count and all_tracks:
        final_tracks = all_tracks[:count]

    return {
        "title": title,
        "description": desc,
        "languages": clean_langs,
        "mood": mood,
        "era": era,
        "prompt": prompt,
        "tracks": final_tracks
    }

# ==============================================================================
# Master AI Playlist Coordinator: LLM + Search Mapping + Heuristic Fallback
# ==============================================================================
async def create_ai_playlist_unified(
    languages: List[str],
    mood: str,
    era: str = "latest",
    prompt: str = "",
    count: int = 12
) -> Dict[str, Any]:
    """Unifies LLM intelligence with search mapping and guaranteed heuristic fallback."""
    clean_langs = [l.strip().lower() for l in languages if l.strip()]
    if not clean_langs:
        clean_langs = ["telugu", "hindi"]

    # 1. Attempt LLM curation
    llm_recommendations = await query_llm_for_playlist(prompt, clean_langs, mood, era, count)

    if llm_recommendations and len(llm_recommendations) > 0:
        safe_log(f"[AI] Mapping {len(llm_recommendations)} LLM-recommended songs to YouTube...")
        # Search YouTube for each recommended song in parallel
        tasks = []
        for item in llm_recommendations:
            track_title = item.get("title", "")
            track_artist = item.get("artist", "")
            track_lang = item.get("language", clean_langs[0])
            search_query = f"{track_title} {track_artist} song"
            tasks.append(async_search_youtube(search_query, max_results=1, language_hint=track_lang))

        mapped_results = await asyncio.gather(*tasks, return_exceptions=True)
        resolved_tracks: List[Dict[str, Any]] = []
        seen_ids = set()

        for idx, res in enumerate(mapped_results):
            if isinstance(res, list) and len(res) > 0:
                t = res[0]
                if t["id"] not in seen_ids:
                    seen_ids.add(t["id"])
                    # Use clean title/artist from LLM if available
                    t["title"] = llm_recommendations[idx].get("title") or t["title"]
                    t["artist"] = llm_recommendations[idx].get("artist") or t["artist"]
                    t["videoId"] = t["id"]
                    resolved_tracks.append(t)

        if len(resolved_tracks) >= min(4, count // 2):
            mood_label = MOOD_MAP.get(mood.lower(), {}).get("adj", "Mix")
            title = f"{' + '.join([l.capitalize() for l in clean_langs])}: {mood_label}"
            desc = f"Curated by AI based on {mood} vibes in {', '.join([l.capitalize() for l in clean_langs])}."
            if prompt: desc += f" Inspired by: \"{prompt}\""
            return {
                "title": title,
                "description": desc,
                "languages": clean_langs,
                "mood": mood,
                "era": era,
                "prompt": prompt,
                "tracks": resolved_tracks[:count]
            }

    # 2. Seamless Heuristic Fallback
    safe_log("[AI] Generating playlist via High-Speed Heuristic Engine...")
    return await generate_ai_playlist_heuristic(clean_langs, mood, era, prompt, count)

# ==============================================================================
# API Routes
# ==============================================================================
@app.post("/api/ai-playlist")
async def api_create_ai_playlist(request: Request):
    """Generates an AI playlist from JSON request body with strict input sanitization."""
    try:
        body = await request.body()
        if len(body) > 10240:
            return JSONResponse(status_code=413, content={"error": "Payload too large. Max 10KB allowed."})
        data = json.loads(body.decode("utf-8")) if body else {}
    except Exception:
        data = {}

    raw_langs = data.get("languages", ["telugu", "hindi"])
    if isinstance(raw_langs, list):
        languages = [re.sub(r'[^a-zA-Z0-9_\-\s]', '', str(l)).strip()[:30] for l in raw_langs][:5]
    else:
        languages = ["telugu", "hindi"]

    mood = re.sub(r'[^a-zA-Z0-9_\-\s]', '', str(data.get("mood", "romantic"))).strip()[:40]
    era = re.sub(r'[^a-zA-Z0-9_\-\s]', '', str(data.get("era", "latest"))).strip()[:40]
    prompt = re.sub(r'[\r\n\t]+', ' ', str(data.get("prompt", ""))).strip()[:200]
    try:
        count = max(1, min(25, int(data.get("count", 12))))
    except (ValueError, TypeError):
        count = 12

    return await create_ai_playlist_unified(languages, mood, era, prompt, count)

@app.get("/api/ai-playlist")
async def api_get_ai_playlist(
    langs: str = Query("telugu,hindi", max_length=150, description="Comma separated languages"),
    mood: str = Query("romantic", max_length=50),
    era: str = Query("latest", max_length=50),
    prompt: str = Query("", max_length=200),
    count: int = Query(12, ge=1, le=25)
):
    """GET fallback for AI playlist generation with input sanitization."""
    lang_list = [re.sub(r'[^a-zA-Z0-9_\-\s]', '', l).strip()[:30] for l in langs.split(",") if l.strip()][:5]
    clean_mood = re.sub(r'[^a-zA-Z0-9_\-\s]', '', mood).strip()[:40]
    clean_era = re.sub(r'[^a-zA-Z0-9_\-\s]', '', era).strip()[:40]
    clean_prompt = re.sub(r'[\r\n\t]+', ' ', prompt).strip()[:200]
    clean_count = max(1, min(25, count))
    return await create_ai_playlist_unified(lang_list, clean_mood, clean_era, clean_prompt, clean_count)

# ==============================================================================
# Spotify Playlist Importer Engine (Embed Scraper - No Auth Required)
# ==============================================================================
def extract_spotify_entity(url_or_uri: str) -> Optional[Tuple[str, str]]:
    """Extracts entity type ('playlist', 'album', 'track') and Spotify ID from URL or URI."""
    if not url_or_uri:
        return None
    url_or_uri = url_or_uri.strip()
    match = re.search(r"open\.spotify\.com/(playlist|album|track)/([a-zA-Z0-9]+)", url_or_uri)
    if match:
        return match.group(1), match.group(2)
    match_uri = re.search(r"spotify:(playlist|album|track):([a-zA-Z0-9]+)", url_or_uri)
    if match_uri:
        return match_uri.group(1), match_uri.group(2)
    if re.match(r"^[a-zA-Z0-9]{22}$", url_or_uri):
        return "playlist", url_or_uri
    return None

def fetch_spotify_playlist(entity_type: str, entity_id: str) -> Optional[Dict[str, Any]]:
    """Fetches public playlist/album/track metadata and tracks from Spotify embed endpoint."""
    embed_url = f"https://open.spotify.com/embed/{entity_type}/{entity_id}"
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9"
    }
    try:
        resp = STREAM_SESSION.get(embed_url, headers=headers, timeout=6.0)
        if resp.status_code != 200:
            safe_log(f"[Spotify Scrape] Failed status {resp.status_code} for {embed_url}")
            return None

        m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', resp.text, re.DOTALL)
        if not m:
            safe_log(f"[Spotify Scrape] __NEXT_DATA__ not found for {embed_url}")
            return None

        data = json.loads(m.group(1))
        entity = data.get("props", {}).get("pageProps", {}).get("state", {}).get("data", {}).get("entity")
        if not entity:
            safe_log(f"[Spotify Scrape] entity not found in pageProps")
            return None

        title = entity.get("title") or entity.get("name") or "Spotify Playlist"
        subtitle = entity.get("subtitle") or "Imported from Spotify"

        cover_url = ""
        cover_art = entity.get("coverArt") or {}
        sources = cover_art.get("sources") or []
        if sources and isinstance(sources, list) and sources[0].get("url"):
            cover_url = sources[0]["url"]
        if not cover_url:
            vis_images = entity.get("visualIdentity", {}).get("image", [])
            if vis_images and isinstance(vis_images, list):
                cover_url = vis_images[-1].get("url") or vis_images[0].get("url", "")
        if not cover_url:
            cover_url = "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=300"

        raw_tracks = entity.get("trackList")
        if raw_tracks is None:
            raw_tracks = [entity]

        tracks = []
        for idx, tr in enumerate(raw_tracks):
            track_title = (tr.get("title") or tr.get("name") or "").strip()
            if not track_title:
                continue
            raw_artist = tr.get("subtitle") or ""
            track_artist = raw_artist.replace("\u00a0", " ").strip()
            if not track_artist:
                track_artist = subtitle.replace("\u00a0", " ").strip()

            dur_ms = tr.get("duration") or 0
            dur_sec = max(1, int(dur_ms / 1000)) if dur_ms else 180
            mins = dur_sec // 60
            secs = dur_sec % 60
            duration_str = f"{mins}:{secs:02d}"

            track_uri = tr.get("uri") or ""
            track_sp_id = track_uri.split(":")[-1] if ":" in track_uri else f"{entity_id}_{idx}"
            synth_id = f"sp_{entity_id[:10]}_{idx}"

            query_hint = f"{track_title} {track_artist}".strip()
            trim_cache_if_needed(VIDEO_TITLE_MAP, max_size=MAX_TITLE_MAP_ENTRIES)
            VIDEO_TITLE_MAP[synth_id] = query_hint

            tracks.append({
                "id": synth_id,
                "title": track_title,
                "artist": track_artist,
                "duration": duration_str,
                "duration_seconds": dur_sec,
                "thumbnail": cover_url,
                "source": "spotify",
                "spotify_id": track_sp_id,
                "query": query_hint
            })

        return {
            "id": f"pl_spotify_{entity_id}",
            "name": title,
            "description": subtitle,
            "cover": cover_url,
            "type": entity_type,
            "spotify_id": entity_id,
            "track_count": len(tracks),
            "tracks": tracks
        }
    except Exception as e:
        safe_log(f"[Spotify Scrape Exception] {e}")
        return None

@app.post("/api/spotify/import")
async def api_import_spotify_post(request: Request):
    """Imports a public Spotify playlist, album, or track with size limits."""
    try:
        body = await request.body()
        if len(body) > 10240:
            return JSONResponse(status_code=413, content={"error": "Payload too large. Max 10KB allowed."})
        data = json.loads(body.decode("utf-8")) if body else {}
    except Exception:
        data = {}
    url = str(data.get("url") or data.get("playlist_url") or "").strip()[:300]
    if not url:
        return JSONResponse(status_code=400, content={"error": "Spotify playlist/album URL is required."})

    extracted = extract_spotify_entity(url)
    if not extracted:
        return JSONResponse(status_code=400, content={"error": "Invalid Spotify URL. Please paste a valid link to a public Spotify playlist, album, or track."})

    entity_type, entity_id = extracted
    result = fetch_spotify_playlist(entity_type, entity_id)
    if not result:
        return JSONResponse(status_code=404, content={"error": "Unable to fetch Spotify playlist. Please ensure the playlist is public and the link is correct."})

    return result

@app.get("/api/spotify/import")
async def api_import_spotify_get(url: str = Query(..., max_length=300, description="Public Spotify playlist or album URL")):
    """GET endpoint for importing a public Spotify playlist, album, or track."""
    url = url.strip()[:300]
    extracted = extract_spotify_entity(url)
    if not extracted:
        return JSONResponse(status_code=400, content={"error": "Invalid Spotify URL. Please paste a valid link to a public Spotify playlist, album, or track."})

    entity_type, entity_id = extracted
    result = fetch_spotify_playlist(entity_type, entity_id)
    if not result:
        return JSONResponse(status_code=404, content={"error": "Unable to fetch Spotify playlist. Please ensure the playlist is public and the link is correct."})

    return result

@app.get("/api/trending")
def get_trending(response: Response, lang: str = Query("all", max_length=30, description="telugu | hindi | english | tamil | punjabi | all")):
    """Returns trending chartbusters with support for all major languages and HTTP caching."""
    response.headers["Cache-Control"] = "public, max-age=3600, stale-while-revalidate=86400"
    lang = re.sub(r'[^a-zA-Z0-9_\-]', '', lang).lower().strip()[:20] or "all"
    if lang == "all":
        all_tracks = []
        t = CURATED_TRACKS.get("telugu", [])
        h = CURATED_TRACKS.get("hindi", [])
        e = CURATED_TRACKS.get("english", [])
        max_len = max(len(t), len(h), len(e))
        for i in range(max_len):
            if i < len(t): all_tracks.append(t[i])
            if i < len(h): all_tracks.append(h[i])
            if i < len(e): all_tracks.append(e[i])
        return {"language": "all", "tracks": all_tracks}
    elif lang in CURATED_TRACKS:
        return {"language": lang, "tracks": CURATED_TRACKS[lang]}
    else:
        search_query = f"{lang} latest hit songs audio"
        tracks = search_youtube(search_query, max_results=12)
        return {"language": lang, "tracks": tracks}

@app.get("/api/search")
async def search(response: Response, q: str = Query(..., min_length=1, max_length=150, description="Search query for song, artist or album")):
    """Returns only official song releases (JioSaavn studio catalog + verified YouTube Artist/Label channels), filtering out fan edits."""
    response.headers["Cache-Control"] = "public, max-age=3600, stale-while-revalidate=86400"
    clean_q = " ".join(re.sub(r'[\r\n\t\x00-\x1f\x7f]', ' ', q).split())[:150]
    if not clean_q:
        return {"query": "", "results": []}

    saavn_results, yt_official = await asyncio.gather(
        async_search_saavn_catalog(clean_q, max_results=10),
        async_search_youtube(clean_q, max_results=15, filter_long=True, official_only=True)
    )

    merged: List[Dict[str, Any]] = []
    seen_keys = set()
    for trk in [*saavn_results, *yt_official]:
        norm_title = re.sub(r'\W+', '', (trk.get("title") or "").lower())
        if not norm_title or norm_title in seen_keys:
            continue
        seen_keys.add(norm_title)
        merged.append(trk)
        if len(merged) >= 15:
            break

    return {"query": clean_q, "results": merged}

@app.get("/api/suggestions")
async def suggestions(response: Response, q: str = Query(..., min_length=1, max_length=100)):
    """Auto-suggestions as user types with sanitized input and HTTP caching."""
    response.headers["Cache-Control"] = "public, max-age=1800, stale-while-revalidate=86400"
    clean_q = " ".join(re.sub(r'[\r\n\t\x00-\x1f\x7f]', ' ', q).split())[:100]
    if not clean_q:
        return {"suggestions": []}
    encoded = urllib.parse.quote(clean_q)
    url = f"https://suggestqueries.google.com/complete/search?client=youtube&ds=yt&q={encoded}"
    try:
        async with httpx.AsyncClient(headers={"User-Agent": "Mozilla/5.0"}, timeout=3.0) as client:
            resp = await client.get(url)
            text = resp.text
            match = re.search(r'\[.*\]', text)
            if match:
                data = json.loads(match.group(0))
                if len(data) > 1 and isinstance(data[1], list):
                    sugs = [item[0] for item in data[1] if isinstance(item, list) and len(item) > 0]
                    return {"suggestions": sugs[:8]}
    except Exception as e:
        safe_log(f"Suggestions error: {e}")
    return {"suggestions": []}

# ==============================================================================
# Cross-Device Library Sync & Cloud Backup
# ==============================================================================
SYNC_DB_PATH = os.path.join(os.path.dirname(__file__), "library_sync.db")

def init_sync_db():
    try:
        with sqlite3.connect(SYNC_DB_PATH) as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS library_sync (
                    code TEXT PRIMARY KEY,
                    playlists TEXT,
                    liked_songs TEXT,
                    updated_at INTEGER
                )
            """)
            conn.commit()
    except Exception as e:
        safe_log(f"Failed to init sync db: {e}")

init_sync_db()

SYNC_CODE_REGEX = re.compile(r"^[A-Z0-9\-]{4,16}$")
MAX_SYNC_PAYLOAD_BYTES = 512 * 1024  # 512 KB

@app.get("/api/sync/generate-code")
def generate_sync_code():
    import string
    digits = ''.join(random.choices(string.digits, k=4))
    letters = ''.join(random.choices(string.ascii_uppercase, k=2))
    return {"code": f"{letters}-{digits}"}

@app.post("/api/sync/save")
async def save_sync_library(request: Request):
    try:
        body = await request.body()
        if len(body) > MAX_SYNC_PAYLOAD_BYTES:
            return JSONResponse(
                status_code=413,
                content={"error": "Payload too large. Maximum library sync size is 512KB."}
            )

        try:
            data = json.loads(body.decode("utf-8")) if body else {}
        except Exception:
            return JSONResponse(status_code=400, content={"error": "Invalid JSON payload."})

        code = (data.get("code") or "").strip().upper()
        if not code or not SYNC_CODE_REGEX.match(code):
            return JSONResponse(
                status_code=400,
                content={"error": "Invalid sync code. Code must be 4-16 alphanumeric characters or hyphens."}
            )

        raw_playlists = data.get("playlists", [])
        raw_liked = data.get("liked_songs", [])
        if not isinstance(raw_playlists, list) or not isinstance(raw_liked, list):
            return JSONResponse(status_code=400, content={"error": "Invalid library data format."})

        # Cap entries to prevent excessive storage consumption
        playlists_clean = raw_playlists[:100]
        liked_clean = raw_liked[:2000]

        playlists = json.dumps(playlists_clean)
        liked_songs = json.dumps(liked_clean)
        now = int(time.time())
        retention_cutoff = now - (90 * 86400)  # 90 days retention

        with sqlite3.connect(SYNC_DB_PATH) as conn:
            # Auto-prune stale sync records
            conn.execute("DELETE FROM library_sync WHERE updated_at < ?", (retention_cutoff,))
            conn.execute("""
                INSERT INTO library_sync (code, playlists, liked_songs, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(code) DO UPDATE SET
                    playlists=excluded.playlists,
                    liked_songs=excluded.liked_songs,
                    updated_at=excluded.updated_at
            """, (code, playlists, liked_songs, now))
            conn.commit()
        return {"status": "ok", "code": code, "updated_at": now}
    except Exception as e:
        safe_log(f"Error saving sync library: {e}")
        return JSONResponse(status_code=500, content={"error": "Database error while saving sync library."})

@app.get("/api/sync/load")
def load_sync_library(code: str = Query(..., min_length=4, max_length=16)):
    clean_code = code.strip().upper()
    if not SYNC_CODE_REGEX.match(clean_code):
        return JSONResponse(status_code=400, content={"error": "Invalid sync code format."})

    try:
        with sqlite3.connect(SYNC_DB_PATH) as conn:
            cur = conn.cursor()
            cur.execute("SELECT playlists, liked_songs, updated_at FROM library_sync WHERE code = ?", (clean_code,))
            row = cur.fetchone()
            if not row:
                return JSONResponse(status_code=404, content={"error": "Sync code not found. Please verify your code."})

            try:
                playlists = json.loads(row[0]) if row[0] else []
            except Exception:
                playlists = []
            try:
                liked_songs = json.loads(row[1]) if row[1] else []
            except Exception:
                liked_songs = []
            return {"code": clean_code, "playlists": playlists, "liked_songs": liked_songs, "updated_at": row[2]}
    except Exception as e:
        safe_log(f"Error loading sync library: {e}")
        return JSONResponse(status_code=500, content={"error": "Database error while loading sync library."})

# ==============================================================================
# Admin & Diagnostics Endpoints (Protected by verify_admin_access)
# ==============================================================================
@app.get("/api/admin/verify", dependencies=[Depends(verify_admin_access)])
def admin_verify():
    """Confirms valid admin credentials."""
    return {"status": "authenticated", "role": "admin", "timestamp": int(time.time())}

@app.get("/api/admin/status", dependencies=[Depends(verify_admin_access)])
def admin_status():
    """System health and security monitoring metrics."""
    sync_count = 0
    try:
        with sqlite3.connect(SYNC_DB_PATH) as conn:
            cur = conn.cursor()
            cur.execute("SELECT COUNT(*) FROM library_sync")
            sync_count = cur.fetchone()[0]
    except Exception:
        pass

    return {
        "status": "healthy",
        "env": os.environ.get("ENV", "production"),
        "debug_mode": False,
        "search_cache_entries": len(SEARCH_CACHE),
        "audio_url_cache_entries": len(AUDIO_URL_CACHE),
        "lyrics_cache_entries": len(LYRICS_CACHE),
        "sync_records_count": sync_count,
        "cookie_file_present": bool(os.path.exists(COOKIE_FILE_PATH)),
        "groq_configured": bool(os.environ.get("GROQ_API_KEY")),
        "gemini_configured": bool(os.environ.get("GEMINI_API_KEY")),
        "openai_configured": bool(os.environ.get("OPENAI_API_KEY")),
        "admin_auth_configured": bool(ADMIN_SECRET_KEY or os.environ.get("ADMIN_PASSWORD_HASH")),
        "timestamp": int(time.time())
    }

@app.post("/api/admin/cache/clear", dependencies=[Depends(verify_admin_access)])
def admin_clear_cache():
    """Safely purges in-memory caches."""
    SEARCH_CACHE.clear()
    AUDIO_URL_CACHE.clear()
    LYRICS_CACHE.clear()
    return {"status": "cleared", "message": "All runtime caches purged successfully."}

@app.post("/api/admin/hash-password", dependencies=[Depends(verify_admin_access)])
async def admin_hash_password(request: Request):
    """Utility to generate secure PBKDF2 hash for admin passwords."""
    try:
        data = await request.json()
    except Exception:
        data = {}
    password = str(data.get("password") or "")
    if not password or len(password) < 8:
        return JSONResponse(status_code=400, content={"error": "Password must be at least 8 characters long."})
    hashed = hash_password(password)
    return {"hash": hashed, "instructions": "Set this value as ADMIN_PASSWORD_HASH in your environment variables."}

@app.get("/api/debug-extract/{video_id}", dependencies=[Depends(verify_admin_access)])
def debug_extract(video_id: str, use_cookies: bool = False):
    clean_id = re.sub(r'[^a-zA-Z0-9_\-]', '', video_id)[:32]
    if not clean_id:
        return JSONResponse(status_code=400, content={"error": "Invalid video_id"})

    import traceback
    logs = []
    cookie_file = COOKIE_FILE_PATH if (use_cookies and os.path.exists(COOKIE_FILE_PATH)) else None
    cookie_exists = bool(os.path.exists(COOKIE_FILE_PATH))
    cookie_size = os.path.getsize(COOKIE_FILE_PATH) if cookie_exists else 0
    env_cookie = bool(os.environ.get("YTDL_COOKIES"))

    for client_name in ['visionos', 'android', 'android_vr', 'mweb', 'tv', 'web_embedded']:
        opts = {
            'format': 'bestaudio/best',
            'quiet': True,
            'no_warnings': True,
            'skip_download': True,
            'noplaylist': True,
            'extractor_args': {'youtube': {'player_client': [client_name]}}
        }
        if cookie_file:
            opts['cookiefile'] = cookie_file
        try:
            with yt_dlp.YoutubeDL(opts) as ydl:
                info = ydl.extract_info(f"https://www.youtube.com/watch?v={clean_id}", download=False)
                formats = info.get('formats', [])
                audio_fmts = [f for f in formats if f.get('vcodec') == 'none' and f.get('acodec') != 'none']
                logs.append({
                    "client": client_name,
                    "success": True,
                    "has_url": bool(info.get('url')),
                    "vcodec": info.get('vcodec'),
                    "format_id": info.get('format_id'),
                    "audio_formats": len(audio_fmts)
                })
        except Exception as e:
            logs.append({"client": client_name, "success": False, "error": str(e)[:150]})
    return {
        "video_id": clean_id,
        "cookie_file_exists": cookie_exists,
        "cookie_file_size": cookie_size,
        "env_cookie_present": env_cookie,
        "used_cookies": bool(cookie_file),
        "logs": logs
    }

@app.get("/api/debug-trace/{video_id}", dependencies=[Depends(verify_admin_access)])
def debug_trace(
    video_id: str,
    title: Optional[str] = None,
    dur: Optional[str] = None,
    artist: Optional[str] = None
):
    clean_id = re.sub(r'[^a-zA-Z0-9_\-]', '', video_id)[:32]
    if not clean_id:
        return JSONResponse(status_code=400, content={"error": "Invalid video_id"})

    t0 = time.time()
    steps = []
    
    curated_info = VIDEO_INFO_MAP.get(clean_id)
    curated_map_entry = CURATED_STREAM_MAP.get(clean_id)
    steps.append({"step": "curated_lookup", "curated": curated_info, "in_stream_map": bool(curated_map_entry), "elapsed": time.time() - t0})
    
    query_hint = (title or "").strip()
    if not query_hint:
        query_hint = VIDEO_TITLE_MAP.get(clean_id, "")
    if not query_hint and curated_info:
        query_hint = f"{curated_info.get('title', '')} {curated_info.get('artist', '')}".strip()
    steps.append({"step": "query_hint", "query_hint": query_hint, "elapsed": time.time() - t0})
    
    exp_dur = parse_duration_to_seconds(dur) if dur else (curated_info.get("duration") if curated_info else None)
    exp_art = artist if artist else (curated_info.get("artist") if curated_info else None)
    saavn_t0 = time.time()
    saavn_logs = []
    saavn_res = resolve_saavn_stream(query_hint, expected_duration=exp_dur, expected_artist=exp_art, debug_logs=saavn_logs)
    
    # Candidate probe for diagnostics
    raw_probe = []
    if not saavn_res:
        try:
            probe_url = f'https://www.jiosaavn.com/api.php?__call=search.getResults&_marker=0&q={urllib.parse.quote(query_hint)}&ctx=android&_format=json&p=1&n=5&geo=in&country=in&cc=in'
            pr = STREAM_SESSION.get(probe_url, headers={'User-Agent': 'Mozilla/5.0', 'Cookie': 'geo=103.211.230.1%2CIN%2CTelangana%2CHyderabad%2C500028; DL=english; mm_latlong=17.3843%2C78.4583', 'X-Forwarded-For': '103.211.230.1'}, timeout=2.5)
            if pr.status_code == 200:
                pdata = pr.json()
                for s in pdata.get('results', [])[:5]:
                    raw_probe.append({
                        "song": s.get("song"),
                        "artist": s.get("primary_artists"),
                        "duration": s.get("duration"),
                        "has_enc": bool(s.get("encrypted_media_url"))
                    })
        except Exception as probe_ex:
            raw_probe.append({"error": str(probe_ex)[:100]})

    steps.append({
        "step": "saavn",
        "has_result": bool(saavn_res),
        "source": saavn_res.get("source") if saavn_res else None,
        "duration": saavn_res.get("duration") if saavn_res else None,
        "song": saavn_res.get("song") if saavn_res else None,
        "artist": saavn_res.get("artist") if saavn_res else None,
        "url": saavn_res.get("url") if saavn_res else None,
        "logs": saavn_logs,
        "raw_probe": raw_probe,
        "elapsed": time.time() - saavn_t0
    })

    # yt-dlp test probe with 4s timeout and 0 retries
    ytdl_t0 = time.time()
    ytdl_res = None
    ytdl_err = None
    try:
        opts = {
            'format': AUDIO_FORMAT_SELECTOR,
            'quiet': True,
            'no_warnings': True,
            'skip_download': True,
            'noplaylist': True,
            'cachedir': False,
            'socket_timeout': 4,
            'extractor_retries': 0,
            'extractor_args': YTDL_CLIENT_ARGS,
        }
        with yt_dlp.YoutubeDL(opts) as ydl:
            inf = ydl.extract_info(f"https://www.youtube.com/watch?v={clean_id}", download=False)
            if inf and inf.get("url"):
                ytdl_res = {
                    "format_id": inf.get("format_id"),
                    "vcodec": inf.get("vcodec"),
                    "acodec": inf.get("acodec"),
                    "duration": inf.get("duration"),
                    "has_url": bool(inf.get("url"))
                }
    except Exception as e:
        ytdl_err = str(e)[:200]
    finally:
        import gc; gc.collect()

    steps.append({
        "step": "yt_dlp",
        "has_result": bool(ytdl_res),
        "info": ytdl_res,
        "error": ytdl_err,
        "elapsed": time.time() - ytdl_t0
    })

    return {
        "video_id": clean_id,
        "total_time": time.time() - t0,
        "steps": steps
    }

@app.get("/api/audio-info/{video_id}")
def get_audio_info(
    video_id: str,
    title: Optional[str] = None,
    dur: Optional[str] = None,
    duration: Optional[str] = None,
    artist: Optional[str] = None
):
    """Returns direct audio stream URL and proxied stream URL."""
    clean_id = re.sub(r'[^a-zA-Z0-9_\-]', '', video_id)[:64]
    if not clean_id:
        return JSONResponse(status_code=400, content={"error": "Invalid video_id"})
    dur_param = dur or duration
    expected_dur = parse_duration_to_seconds(dur_param) if dur_param else None
    meta = get_audio_metadata(clean_id, title, expected_duration=expected_dur, expected_artist=artist)
    if not meta:
        return JSONResponse(status_code=404, content={"error": "Audio stream not found", "videoId": clean_id})
    return {
        "video_id": clean_id,
        "videoId": clean_id,
        "audio_url": meta["url"],
        "stream_url": f"/api/stream/{clean_id}",
        "content_type": meta.get("content_type", "audio/mp4"),
        "duration": meta.get("duration"),
        "filesize": meta.get("filesize")
    }

@app.get("/api/stream/{video_id}")
def stream_audio(
    video_id: str,
    request: Request,
    title: Optional[str] = None,
    dur: Optional[str] = None,
    duration: Optional[str] = None,
    artist: Optional[str] = None
):
    clean_id = re.sub(r'[^a-zA-Z0-9_\-]', '', video_id)[:64]
    if not clean_id:
        return JSONResponse(status_code=400, content={"error": "Invalid video_id"})
    """
    Direct inline audio stream proxy with HTTP 206 Partial Content, Range headers,
    resilient chunk streaming, and clean client disconnect handling.
    """
    dur_param = dur or duration
    expected_dur = parse_duration_to_seconds(dur_param) if dur_param else None
    meta = get_audio_metadata(clean_id, title, expected_duration=expected_dur, expected_artist=artist)
    if not meta or not meta.get("url"):
        safe_log(f"[Stream 404] Audio stream metadata not found for video_id={clean_id}")
        return JSONResponse(
            status_code=404,
            content={"error": "Audio stream not found", "videoId": clean_id, "detail": "Unable to extract audio formats"}
        )

    range_header = request.headers.get("range")
    req_headers = dict(meta.get("headers", {}))
    if range_header:
        req_headers["Range"] = range_header

    upstream_resp = None
    try:
        # Stream with connection-pooled STREAM_SESSION
        upstream_resp = STREAM_SESSION.get(
            meta["url"],
            headers=req_headers,
            stream=True,
            timeout=(6.0, None)
        )
        # If upstream expired (403/410), force refresh cache once
        if upstream_resp.status_code in (403, 410):
            safe_log(f"[Stream Expired] Upstream HTTP {upstream_resp.status_code} for {clean_id}, re-extracting fresh URL...")
            AUDIO_URL_CACHE.pop(clean_id, None)
            meta = get_audio_metadata(clean_id, title, force_refresh=True, expected_duration=expected_dur, expected_artist=artist)
            if not meta or not meta.get("url"):
                return JSONResponse(status_code=404, content={"error": "Audio stream expired and re-extraction failed", "videoId": clean_id})
            req_headers = dict(meta.get("headers", {}))
            if range_header:
                req_headers["Range"] = range_header
            upstream_resp = STREAM_SESSION.get(meta["url"], headers=req_headers, stream=True, timeout=(6.0, None))
    except Exception as ex:
        safe_log(f"[Stream Connection Error] video_id={clean_id}: {ex}")
        try:
            AUDIO_URL_CACHE.pop(clean_id, None)
            meta = get_audio_metadata(clean_id, title, force_refresh=True, expected_duration=expected_dur, expected_artist=artist)
            if meta and meta.get("url"):
                req_headers = dict(meta.get("headers", {}))
                if range_header:
                    req_headers["Range"] = range_header
                upstream_resp = STREAM_SESSION.get(meta["url"], headers=req_headers, stream=True, timeout=(6.0, None))
        except Exception:
            pass

    if upstream_resp is None or upstream_resp.status_code >= 400:
        status_code = upstream_resp.status_code if upstream_resp else 502
        safe_log(f"[Stream Upstream Failed] video_id={clean_id} status={status_code}")
        return JSONResponse(status_code=status_code, content={"error": "Failed to stream audio", "videoId": clean_id})

    # Determine container & Content-Type
    ext = meta.get("ext", "m4a").lower()
    raw_ct = (upstream_resp.headers.get("Content-Type") or meta.get("content_type") or "").lower()
    if "webm" in ext or "webm" in raw_ct or "opus" in raw_ct:
        content_type = "audio/webm"
    else:
        content_type = "audio/mp4"

    res_status = upstream_resp.status_code
    res_headers = {
        "Content-Type": content_type,
        "Accept-Ranges": "bytes",
        "Content-Disposition": "inline",
        "Cache-Control": "public, max-age=1800",
    }

    # RFC 7233 compliant Content-Range handling:
    # 206 Partial Content MUST have Content-Range header.
    if "Content-Range" in upstream_resp.headers:
        res_headers["Content-Range"] = upstream_resp.headers["Content-Range"]
        res_status = 206
    elif range_header:
        cl_val = upstream_resp.headers.get("Content-Length") or meta.get("filesize")
        if cl_val:
            try:
                cl = int(cl_val)
                # Synthesize Content-Range if starting from byte 0
                if range_header.strip() in ("bytes=0-", "bytes=0"):
                    res_headers["Content-Range"] = f"bytes 0-{cl - 1}/{cl}"
                    res_status = 206
            except Exception:
                pass

    # Forward Content-Length
    if "Content-Length" in upstream_resp.headers:
        res_headers["Content-Length"] = upstream_resp.headers["Content-Length"]
    elif meta.get("filesize"):
        res_headers["Content-Length"] = str(meta["filesize"])

    format_id = meta.get("format_id", "unknown")
    safe_log(
        f"[Stream Start] video_id={video_id} format={format_id} "
        f"upstream_status={upstream_resp.status_code} res_status={res_status} "
        f"range={range_header} content_type={content_type} "
        f"content_length={res_headers.get('Content-Length')}"
    )

    def iterfile():
        bytes_streamed = 0
        try:
            for chunk in upstream_resp.iter_content(chunk_size=64 * 1024):
                if chunk:
                    bytes_streamed += len(chunk)
                    yield chunk
            safe_log(f"[Stream Finished] video_id={video_id} format={format_id} total_bytes={bytes_streamed}")
        except (BrokenPipeError, ConnectionResetError) as e:
            safe_log(f"[Client Disconnected] video_id={video_id} after {bytes_streamed} bytes: {e}")
        except Exception as ex:
            if type(ex).__name__ in ("ClientDisconnected", "ConnectionResetError", "BrokenPipeError"):
                safe_log(f"[Client Disconnected] video_id={video_id} after {bytes_streamed} bytes: {ex}")
            else:
                safe_log(f"[Stream Exception] video_id={video_id} after {bytes_streamed} bytes: {ex}")
        finally:
            try:
                upstream_resp.close()
            except Exception:
                pass

    return StreamingResponse(
        iterfile(),
        status_code=res_status,
        headers=res_headers
    )

# ==============================================================================
# Synchronized Lyrics Engine (LRCLIB + Curated Studio Mappings)
# ==============================================================================
def parse_lrc(lrc_text: str) -> List[Dict[str, Any]]:
    """Parses standard LRC format [mm:ss.xx] into structured timestamped line objects."""
    if not lrc_text:
        return []
    lines = []
    tag_pattern = re.compile(r'\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]')
    for raw_line in lrc_text.splitlines():
        raw_line = raw_line.strip()
        if not raw_line:
            continue
        tags = list(tag_pattern.finditer(raw_line))
        if not tags:
            continue
        last_match = tags[-1]
        text = raw_line[last_match.end():].strip()
        # Omit LRC metadata headers like [ar:...], [al:...], [offset:...]
        if re.match(r'^[a-zA-Z]{2,}:', text):
            continue
        for m in tags:
            minutes = int(m.group(1))
            seconds = int(m.group(2))
            millis = m.group(3)
            sub_sec = (int(millis) / (100.0 if len(millis) == 2 else 1000.0)) if millis else 0.0
            total_time = round(minutes * 60 + seconds + sub_sec, 2)
            lines.append({"time": total_time, "text": text or "♪"})
    lines.sort(key=lambda x: x["time"])
    return lines

FEIN_STUDIO_LRC = """[00:09.19] Just come outside, for the night (yeah)
[00:12.51] Take your time, get your light (yeah)
[00:15.76] Johnny Dang, yeah, yeah
[00:18.95] I been out geekin'
[00:22.16] Bitch
[00:22.62] FE!N, FE!N, FE!N, FE!N, FE!N (yeah)
[00:25.75] FE!N, FE!N, FE!N, FE!N, FE!N (yeah)
[00:29.13] FE!N, FE!N, FE!N, FE!N, FE!N
[00:32.22] FE!N, FE!N (yeah), FE!N, FE!N, FE!N
[00:35.44] 
[00:37.54] The career's more at stake when you in your prime (at stake)
[00:40.71] Fuck that paper, baby, my face on the dotted line (dot, yeah)
[00:44.10] I been flyin' out of town for some peace of mind (yeah, yeah, bitch)
[00:47.31] It's like always they just want a piece of mine (ah)
[00:50.52] I been focused on the future, never on right now (ah)
[00:53.93] But I'm sippin', not kombucha, either pink or brown (it's lit)
[00:57.09] I'm the one that introduced you to the you right now (mm, let's go)
[01:01.28] Oh my God, that bitch bite (that bitch bite)
[01:04.37] But alright (alright), tryna vibe (tryna vibe this)
[01:07.65] In the night, come alive
[01:10.91] Ain't asleep, ain't a-, ain't a-, ain't-ain't
[01:14.53] FE!N, FE!N, FE!N, FE!N, FE!N
[01:17.74] FE!N, FE!N, FE!N, FE!N, FE!N
[01:21.07] FE!N, FE!N, FE!N, FE!N, FE!N
[01:24.19] FE!N, FE!N, FE!N, FE!N
[01:27.38] FE!N, FE!N, FE!N, FE!N, FE!N
[01:32.30] Syrup, woah, what?
[01:38.69] What?
[01:41.66] (Homixide, Homixide, Homixide, Homixide)
[01:42.84] What? (Yeah)
[01:46.39] Woah, woah (yeah, yeah)
[01:47.49] (Homixide, Homixide, Homixide, Homixide)
[01:48.93] Hit, yeah, hold up (yeah)
[01:50.40] Yeah, I just been poppin' my shit and gettin' it live, hold up (shit)
[01:53.86] Yeah, you try to come wrong 'bout this shit, we poppin' your tires, hold up (shit)
[01:56.89] Uh, hundred round, woah, feelin' like I'm on ten
[02:00.77] Playin' both sides with these hoes (hold up)
[02:02.19] Shawty, I'm fuckin' your friend (hold up)
[02:03.94] I've been goin' crazy, shawty, I've been in the deep end
[02:07.10] She not innocent, uh, she just tryna go
[02:09.51] FE!N (talkin' 'bout), FE!N, FE!N (yeah), FE!N, FE!N (Syrup, oh, oh, what? Syrup)
[02:13.59] FE!N, FE!N (Syrup), FE!N, FE!N, FE!N (oh, oh)
[02:16.01] FE!N, FE!N (talkin' bout), FE!N, FE!N, FE!N, FE!N (talkin' 'bout, let's go)
[02:19.32] I just been icin' my hoes
[02:20.90] I just been drippin' my hoes (drippin' my hoes)
[02:22.53] This is a whole 'nother level, shorty (oh)
[02:24.25] I got these hoes on they toes (hoes on they toes)
[02:25.80] I put the bitch on the road, she tryna fuck on the O, hold up, hold up
[02:29.12] I got this ho with me, she tryna show me somethin', hold up, hold up
[02:32.13] I got flows for days, these niggas ain't know nothin', hold up, yeah
[02:35.55] Me and my bro locked in, you know we on one, hold up (slatt, slatt)
[02:38.82] We in the spot goin' crazy until the sun up
[02:41.96] You worried about that ho, that ho done chose us (slatt, bitch-ass)
[02:44.80] Uh, pistols all in the kitchen, can't give the zip code up, uh, hold up, yeah (wow)
[02:48.59] FE!N, FE!N, FE!N (huh? Huh? Huh? Huh? Yeah)
[02:51.75] Why the fuck these niggas actin' like they know us?
[02:55.38] Double O, Cactus, yeah we towed up (skrrt, skrrt)
[02:58.69] Switch out the bag, these niggas get rolled up, hold up (it's lit, slatt)
[03:01.85] Everything hit, hold up, everything Homixide, Homixide (Homixide, Homixide, Homixide, Homixide)
[03:04.94] FE!N, FE!N, FE!N, FE!N, FE!N, FE!N
[03:08.24] (Homixide, Homixide, Homixide, Homixide, Homixide, Homixide, Homixide)"""

CURATED_LYRICS: Dict[str, str] = {
    "b9synwjqbn8": FEIN_STUDIO_LRC,
    "u-l4ya3ejko": FEIN_STUDIO_LRC,
    "3oude-w4hmge": FEIN_STUDIO_LRC,
    "3oudew4hmge": FEIN_STUDIO_LRC,
    "fein": FEIN_STUDIO_LRC,
    "fe!n": FEIN_STUDIO_LRC,
}

TELUGU_TRACK_IDS = {
    "g44vxmcfh4", "_0ak7rwplmu", "ybbg6v6zerc", "2mdcvzruyzq", "-gydnfptgus",
    "vqtx4eswify", "amgn686qci0", "edvydlhcviy", "lh6c2btm8p0", "4_eegjhsbmo",
    "lpezoe8zihi", "dokqeqgnjwy", "gvyuuxdrdr4", "a-yrni_zzqy", "n26h9rkchy4",
    "wnhvcmmdnrw", "fla_f979gfu"
}
for _t in CURATED_TRACKS.get("telugu", []):
    if _t.get("id"):
        TELUGU_TRACK_IDS.add(_t["id"].strip().lower())

TELUGU_KEYWORDS = {
    "telugu", "mella mellaga", "mellaga mellaga", "mellaga karagani", "mellaga",
    "hey idi nenena", "hey idhi nenena", "vellipomaake", "vellipomaakey",
    "chi la sow", "varsham", "solo brathuke so better", "samajavaragamana",
    "butta bomma", "ramuloo ramulaa", "saranga dariya", "oo antava", "srivalli",
    "naatu naatu", "dheevara", "pilla raa"
}

def is_telugu_song(title: str, artist: Optional[str] = None, vid_id: Optional[str] = None, lang: Optional[str] = None) -> bool:
    if lang and lang.strip().lower() == "telugu":
        return True
    vid = (vid_id or "").strip().lower()
    if vid and vid in TELUGU_TRACK_IDS:
        return True
    if vid and vid in VIDEO_INFO_MAP:
        v_info = VIDEO_INFO_MAP[vid]
        if (v_info.get("language") or "").strip().lower() == "telugu":
            return True
    clean_title = (title or "").lower()
    clean_artist = (artist or "").lower()
    if "telugu" in clean_title or "telugu" in clean_artist:
        return True
    for kw in TELUGU_KEYWORDS:
        if kw in clean_title:
            return True
    return False

LYRICS_CACHE: Dict[str, Dict[str, Any]] = {}
MAX_LYRICS_CACHE_ENTRIES = 500

@app.get("/api/lyrics")
async def get_lyrics(
    response: Response,
    title: str = Query(..., description="Song title"),
    artist: Optional[str] = Query(None, description="Artist name"),
    duration: Optional[str] = Query(None, description="Duration in seconds or mm:ss"),
    id: Optional[str] = Query(None, description="Video ID or Track ID"),
    lang: Optional[str] = Query(None, description="Song language")
):
    """
    Returns time-synchronized lyrics (LRC lines with millisecond precision) or plain lyrics.
    Leverages curated studio lyrics, LRCLIB API, and high-performance in-memory caching.
    Lyrics are explicitly disabled for Telugu songs.
    """
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    clean_t = re.sub(r'[\(\[\{].*?[\)\]\}]', '', title).strip().lower()
    clean_t = re.sub(r'[-–—|:]+', ' ', clean_t)
    clean_t = re.sub(r'\s+', ' ', clean_t).strip()
    vid_key = (id or "").strip().lower()
    dur_sec = parse_duration_to_seconds(duration) if duration else None
    if vid_key and vid_key in CURATED_STREAM_MAP:
        cur_dur = CURATED_STREAM_MAP[vid_key].get("duration")
        if cur_dur and cur_dur > 30:
            dur_sec = cur_dur

    expected_dur_sec = dur_sec

    # Block lyrics for Telugu songs completely
    if is_telugu_song(title, artist, id, lang):
        return {
            "status": "not_found",
            "success": False,
            "available": False,
            "synced": False,
            "lines": [],
            "plain": "",
            "message": "Lyrics are disabled for Telugu songs",
            "title": title,
            "artist": artist
        }

    # 1. Curated fast-path by exact track ID or title keyword
    clean_t_simple = re.sub(r'[^a-zA-Z0-9]', '', clean_t)
    if vid_key and vid_key in CURATED_LYRICS:
        lrc = CURATED_LYRICS[vid_key]
        return {
            "status": "ok",
            "success": True,
            "available": True,
            "synced": True,
            "lines": parse_lrc(lrc),
            "plain": re.sub(r'\[.*?\]', '', lrc).strip(),
            "source": "curated",
            "title": title,
            "artist": artist or "Swarify"
        }

    for ck, lrc in CURATED_LYRICS.items():
        if ck in vid_key or (len(ck) >= 4 and (ck in clean_t or ck in clean_t_simple)):
            return {
                "status": "ok",
                "success": True,
                "available": True,
                "synced": True,
                "lines": parse_lrc(lrc),
                "plain": re.sub(r'\[.*?\]', '', lrc).strip(),
                "source": "curated",
                "title": title,
                "artist": artist or "Swarify"
            }

    # 2. In-memory cache check
    cache_key = f"{clean_t}::{vid_key}"
    if cache_key in LYRICS_CACHE:
        item = LYRICS_CACHE[cache_key]
        if time.time() - item["timestamp"] < 86400 * 3:  # 3 days
            return item["data"]

    # 3. Dynamic LRCLIB lookup
    clean_art = (artist or "").strip()
    clean_art = re.sub(r'\s+and\s+\d+\s+more\b', '', clean_art, flags=re.IGNORECASE).strip()
    if is_music_label_or_channel(clean_art):
        clean_art = ""

    expected_dur_sec = parse_duration_to_seconds(duration) if duration else None

    lrclib_headers = {
        "User-Agent": "Swarify-Music/1.0 (https://swarify-music-b0e9.onrender.com)"
    }

    async with httpx.AsyncClient(headers=lrclib_headers, timeout=5.0) as client:
        # A. Direct GET
        get_params: Dict[str, Any] = {"track_name": clean_t}
        if clean_art:
            get_params["artist_name"] = clean_art
        if expected_dur_sec and expected_dur_sec > 30:
            get_params["duration"] = expected_dur_sec

        try:
            resp = await client.get("https://lrclib.net/api/get", params=get_params)
            if resp.status_code == 200:
                data = resp.json()
                if data.get("syncedLyrics"):
                    res_data = {
                        "status": "ok",
                        "success": True,
                        "available": True,
                        "synced": True,
                        "lines": parse_lrc(data["syncedLyrics"]),
                        "plain": data.get("plainLyrics", ""),
                        "source": "lrclib",
                        "title": data.get("name", title),
                        "artist": data.get("artistName", artist)
                    }
                    trim_cache_if_needed(LYRICS_CACHE, max_size=MAX_LYRICS_CACHE_ENTRIES)
                    LYRICS_CACHE[cache_key] = {"timestamp": time.time(), "data": res_data}
                    return res_data
                elif data.get("plainLyrics"):
                    plain_lines = [{"time": None, "text": l.strip()} for l in data["plainLyrics"].splitlines() if l.strip()]
                    res_data = {
                        "status": "ok",
                        "success": True,
                        "available": True,
                        "synced": False,
                        "lines": plain_lines,
                        "plain": data["plainLyrics"],
                        "source": "lrclib",
                        "title": data.get("name", title),
                        "artist": data.get("artistName", artist)
                    }
                    trim_cache_if_needed(LYRICS_CACHE, max_size=MAX_LYRICS_CACHE_ENTRIES)
                    LYRICS_CACHE[cache_key] = {"timestamp": time.time(), "data": res_data}
                    return res_data
        except Exception:
            pass

        # B. Fallback Search query
        search_queries = [clean_t]
        if clean_art:
            search_queries.insert(0, f"{clean_t} {clean_art}".strip())

        for sq in search_queries:
            try:
                s_resp = await client.get("https://lrclib.net/api/search", params={"q": sq})
                if s_resp.status_code == 200:
                    results = s_resp.json()
                    if isinstance(results, list) and results:
                        valid_candidates = []
                        for c in results:
                            c_dur = c.get("duration")
                            if expected_dur_sec and c_dur:
                                if abs(c_dur - expected_dur_sec) > 35:
                                    continue
                            valid_candidates.append(c)

                        candidates_pool = valid_candidates if valid_candidates else results
                        best = next((x for x in candidates_pool if x.get("syncedLyrics")), candidates_pool[0])
                        if best.get("syncedLyrics"):
                            res_data = {
                                "status": "ok",
                                "success": True,
                                "available": True,
                                "synced": True,
                                "lines": parse_lrc(best["syncedLyrics"]),
                                "plain": best.get("plainLyrics", ""),
                                "source": "lrclib-search",
                                "title": best.get("name", title),
                                "artist": best.get("artistName", artist)
                            }
                            trim_cache_if_needed(LYRICS_CACHE, max_size=MAX_LYRICS_CACHE_ENTRIES)
                            LYRICS_CACHE[cache_key] = {"timestamp": time.time(), "data": res_data}
                            return res_data
                        elif best.get("plainLyrics"):
                            plain_lines = [{"time": None, "text": l.strip()} for l in best["plainLyrics"].splitlines() if l.strip()]
                            res_data = {
                                "status": "ok",
                                "success": True,
                                "available": True,
                                "synced": False,
                                "lines": plain_lines,
                                "plain": best["plainLyrics"],
                                "source": "lrclib-search",
                                "title": best.get("name", title),
                                "artist": best.get("artistName", artist)
                            }
                            trim_cache_if_needed(LYRICS_CACHE, max_size=MAX_LYRICS_CACHE_ENTRIES)
                            LYRICS_CACHE[cache_key] = {"timestamp": time.time(), "data": res_data}
                            return res_data
            except Exception:
                pass

    # 4. Fallback if no lyrics found
    empty_res = {
        "status": "not_found",
        "success": False,
        "available": False,
        "synced": False,
        "lines": [],
        "plain": "",
        "message": "Lyrics not available for this track",
        "title": title,
        "artist": artist
    }
    trim_cache_if_needed(LYRICS_CACHE, max_size=MAX_LYRICS_CACHE_ENTRIES)
    LYRICS_CACHE[cache_key] = {"timestamp": time.time(), "data": empty_res}
    return empty_res

# Serve static directory
STATIC_DIR = os.path.join(os.path.dirname(__file__), "static")
os.makedirs(STATIC_DIR, exist_ok=True)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

@app.api_route("/", methods=["GET", "HEAD"])
def serve_index():
    index_path = os.path.join(STATIC_DIR, "index.html")
    if os.path.exists(index_path):
        return FileResponse(index_path, headers={"Cache-Control": "no-cache, no-store, must-revalidate"})
    return {"message": "Swarify Music API is running."}

@app.get("/manifest.json")
def serve_manifest():
    manifest_path = os.path.join(STATIC_DIR, "manifest.json")
    if os.path.exists(manifest_path):
        return FileResponse(manifest_path, media_type="application/manifest+json")
    return JSONResponse(status_code=404, content={"error": "manifest not found"})

@app.get("/sw.js")
def serve_service_worker():
    sw_path = os.path.join(STATIC_DIR, "sw.js")
    if os.path.exists(sw_path):
        return FileResponse(
            sw_path,
            media_type="application/javascript",
            headers={
                "Service-Worker-Allowed": "/",
                "Cache-Control": "no-cache, no-store, must-revalidate"
            }
        )
    return JSONResponse(status_code=404, content={"error": "service worker not found"})

@app.get("/static/app.js")
def serve_app_js():
    js_path = os.path.join(STATIC_DIR, "app.js")
    if os.path.exists(js_path):
        return FileResponse(
            js_path,
            media_type="application/javascript",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"}
        )
    return JSONResponse(status_code=404, content={"error": "app.js not found"})

@app.get("/static/styles.css")
def serve_styles_css():
    css_path = os.path.join(STATIC_DIR, "styles.css")
    if os.path.exists(css_path):
        return FileResponse(
            css_path,
            media_type="text/css",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"}
        )
    return JSONResponse(status_code=404, content={"error": "styles.css not found"})

@app.api_route("/download/apk", methods=["GET", "HEAD"])
def download_android_apk():
    """Serves direct Android APK package if available, else provides helpful fallback status."""
    apk_path = os.path.join(STATIC_DIR, "downloads", "Swarify-Music.apk")
    if os.path.exists(apk_path) and os.path.getsize(apk_path) > 0:
        return FileResponse(
            apk_path,
            media_type="application/vnd.android.package-archive",
            filename="Swarify-Music.apk",
            headers={
                "Content-Disposition": 'attachment; filename="Swarify-Music.apk"',
                "Cache-Control": "public, max-age=3600"
            }
        )
    return HTMLResponse(
        content="""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Swarify Android APK</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #000; color: #fff; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; text-align: center; }
    .card { background: #121212; border: 1px solid #282828; border-radius: 16px; padding: 32px 24px; max-width: 440px; width: 100%; box-shadow: 0 16px 32px rgba(0,0,0,0.5); }
    .icon { font-size: 48px; margin-bottom: 16px; }
    h1 { font-size: 1.4rem; margin: 0 0 8px 0; color: #fff; }
    p { color: #b3b3b3; font-size: 0.9rem; line-height: 1.5; margin: 0 0 20px 0; }
    .badge { display: inline-block; background: #1db954; color: #000; font-weight: 700; font-size: 0.75rem; padding: 4px 10px; border-radius: 20px; margin-bottom: 16px; }
    .btn { display: inline-block; background: #1db954; color: #000; font-weight: 700; text-decoration: none; padding: 12px 24px; border-radius: 50px; font-size: 0.95rem; transition: transform 0.2s; }
    .btn:hover { transform: scale(1.04); }
    .instructions { text-align: left; background: #181818; border-radius: 8px; padding: 14px; margin-top: 20px; font-size: 0.82rem; color: #a0a0a0; }
    .instructions ol { margin: 8px 0 0 18px; padding: 0; }
    .instructions li { margin-bottom: 6px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">📱</div>
    <div class="badge">ANDROID PACKAGE</div>
    <h1>Swarify Music Android APK</h1>
    <p>The APK file is being synced to the cloud. You can also install Swarify instantly right now as a PWA with zero download time!</p>
    <a href="/" class="btn">Open Swarify Web App</a>
    <div class="instructions">
      <strong style="color: #fff;">How to install on your home screen right now:</strong>
      <ol>
        <li>Open <a href="/" style="color: #1db954;">swarify</a> in Chrome on your phone</li>
        <li>Tap browser menu <strong>⋮</strong> &rarr; <strong>Install app</strong> or <strong>Add to Home screen</strong></li>
        <li>Enjoy full lock-screen controls and zero ads!</li>
      </ol>
    </div>
  </div>
</body>
</html>""",
        status_code=200
    )

@app.get("/api/app-info")
def get_app_info():
    apk_path = os.path.join(STATIC_DIR, "downloads", "Swarify-Music.apk")
    exists = os.path.exists(apk_path) and os.path.getsize(apk_path) > 0
    size = os.path.getsize(apk_path) if exists else 0
    return {
        "app_name": "Swarify Music",
        "version": "1.0.0",
        "platform": "Android",
        "apk_available": exists,
        "apk_size_bytes": size,
        "apk_size_mb": round(size / (1024 * 1024), 2) if exists else None,
        "download_url": "/download/apk",
        "pwa_available": True
    }


@app.api_route("/health", methods=["GET", "HEAD"])
@app.api_route("/ping", methods=["GET", "HEAD"])
def health_check():
    return {"status": "ok", "service": "Swarify"}

if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("PORT", 8000))
    is_dev = os.environ.get("ENV") == "development"
    uvicorn.run("app:app", host="0.0.0.0", port=port, reload=is_dev)
