import pytest
from fastapi.testclient import TestClient
import app
from app import app as fastapi_app, clean_song_title, parse_duration_to_seconds, is_valid_song_track

client = TestClient(fastapi_app)

def test_health_check():
    """Verify health and ping routes support both GET and HEAD."""
    resp_get = client.get("/health")
    assert resp_get.status_code == 200
    assert resp_get.json() == {"status": "ok", "service": "Swarify"}

    resp_head = client.head("/health")
    assert resp_head.status_code == 200

    resp_ping = client.get("/ping")
    assert resp_ping.status_code == 200

def test_trending_catalog():
    """Verify curated trending tracks cover languages and have valid contracts."""
    resp = client.get("/api/trending?lang=all")
    assert resp.status_code == 200
    data = resp.json()
    assert "tracks" in data
    assert len(data["tracks"]) >= 10

    # Ensure each track has both id and videoId
    for track in data["tracks"][:5]:
        assert "id" in track
        assert "videoId" in track
        assert track["id"] == track["videoId"]
        assert "title" in track
        assert "artist" in track

def test_ai_playlist_post_multilang():
    """Verify AI playlist endpoint works for multi-language requests."""
    payload = {
        "languages": ["telugu", "tamil", "punjabi"],
        "mood": "energetic",
        "era": "latest",
        "prompt": "gym motivation workout pump",
        "count": 6
    }
    resp = client.post("/api/ai-playlist", json=payload)
    assert resp.status_code == 200
    data = resp.json()

    assert "title" in data
    assert "description" in data
    assert "tracks" in data
    assert len(data["tracks"]) >= 3

    # Check contract conformance
    for t in data["tracks"]:
        assert "title" in t
        assert "artist" in t
        assert "id" in t
        assert "videoId" in t
        assert t["id"] == t["videoId"]
        assert "thumbnail" in t

def test_ai_playlist_get_fallback():
    """Verify AI playlist GET fallback endpoint works."""
    resp = client.get("/api/ai-playlist?langs=hindi,english&mood=romantic&era=latest&count=6")
    assert resp.status_code == 200
    data = resp.json()
    assert "tracks" in data
    assert len(data["tracks"]) >= 3

def test_clean_song_title():
    """Verify title cleaning strips unwanted tags, pipes, and bracketed noise."""
    raw = "Fear Song | Devara Part 1 | NTR | Anirudh (Official Music Video) [4K]"
    cleaned = clean_song_title(raw)
    assert "Official Music Video" not in cleaned
    assert "[4K]" not in cleaned
    assert "Fear Song" in cleaned

def test_parse_duration():
    """Verify duration parsing."""
    assert parse_duration_to_seconds("3:30") == 210
    assert parse_duration_to_seconds("1:00:00") == 3600
    assert parse_duration_to_seconds("45") == 45

def test_is_valid_song_track():
    """Verify filtering out multi-hour jukeboxes and long compilations."""
    assert is_valid_song_track("Devara Fear Song", "3:15") is True
    assert is_valid_song_track("Telugu Hits Audio Jukebox", "1:20:00") is False
    assert is_valid_song_track("Romantic Songs Compilation", "45:00") is False
    assert is_valid_song_track("Short Sound Effect", "0:15") is False

def test_parse_duration_edge_cases():
    """Verify duration parsing edge cases and fallback safety."""
    assert parse_duration_to_seconds(None) == 210
    assert parse_duration_to_seconds("") == 210
    assert parse_duration_to_seconds("invalid") == 210
    assert parse_duration_to_seconds("0:00") == 0
    assert parse_duration_to_seconds("2:46") == 166

def test_audio_metadata_format_fallback():
    """Verify audio format selector prioritizes pure audio formats 140/251 without video fallback."""
    from app import AUDIO_FORMAT_SELECTOR, AUDIO_CACHE_TTL
    assert AUDIO_FORMAT_SELECTOR == "140/251/bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio[acodec!=none][vcodec=none]/bestaudio"
    assert AUDIO_CACHE_TTL == 1800

def test_stream_audio_partial_content():
    """Verify /api/stream/{video_id} returns HTTP 206 Partial Content with correct headers."""
    # Use a known fast-extracting track from catalog
    vid = "g44VQxMcFH4"
    resp = client.get(f"/api/stream/{vid}", headers={"Range": "bytes=0-500"})
    assert resp.status_code == 206
    headers = {k.lower(): v for k, v in resp.headers.items()}
    assert headers.get("accept-ranges") == "bytes"
    assert "content-range" in headers
    assert headers["content-range"].startswith("bytes 0-")
    assert "content-length" in headers
    assert "content-type" in headers
    assert "audio/" in headers["content-type"]

def test_stream_audio_404_json():
    """Verify stream endpoint returns 404 JSON on nonexistent or unavailable video ID."""
    resp = client.get("/api/stream/invalid_fake_vid_xyz999", headers={"Range": "bytes=0-100"})
    assert resp.status_code == 404
    data = resp.json()
    assert "error" in data
    assert data["videoId"] == "invalid_fake_vid_xyz999"

def test_pwa_manifest():
    """Verify /manifest.json is served with correct JSON content and standalone display."""
    resp = client.get("/manifest.json")
    assert resp.status_code == 200
    data = resp.json()
    assert data.get("short_name") == "Swarify"
    assert data.get("display") == "standalone"

def test_service_worker_route():
    """Verify /sw.js is served with Service-Worker-Allowed header and no-cache policy."""
    resp = client.get("/sw.js")
    assert resp.status_code == 200
    assert "javascript" in resp.headers.get("content-type", "")
    assert resp.headers.get("service-worker-allowed") == "/"
    assert "no-cache" in resp.headers.get("cache-control", "")

def test_spotify_import_endpoints():
    """Verify Spotify public playlist and album parsing and import endpoints."""
    from app import extract_spotify_entity
    assert extract_spotify_entity("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M") == ("playlist", "37i9dQZF1DXcBWIGoYBM5M")
    assert extract_spotify_entity("spotify:album:4yP0hdKO0NayF8ScNTb4vU") == ("album", "4yP0hdKO0NayF8ScNTb4vU")
    assert extract_spotify_entity("invalid_link") is None

    # Test error handling on bad URL
    bad_resp = client.post("/api/spotify/import", json={"url": "https://not-spotify.com/xyz"})
    assert bad_resp.status_code == 400
    assert "Invalid Spotify URL" in bad_resp.json().get("error", "")

    # Test valid import
    resp = client.post("/api/spotify/import", json={"url": "https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"})
    assert resp.status_code == 200
    data = resp.json()
    assert "Today" in data.get("name", "")
    assert len(data.get("tracks", [])) > 0
    first_track = data["tracks"][0]
    assert first_track["source"] == "spotify"
    assert first_track["id"].startswith("sp_")

def test_download_apk_endpoint():
    """Verify /download/apk returns fallback HTML when APK is pending or binary APK when present."""
    resp = client.get("/download/apk")
    assert resp.status_code == 200
    assert "text/html" in resp.headers.get("content-type", "") or "application/vnd.android.package-archive" in resp.headers.get("content-type", "")

def test_app_info_endpoint():
    """Verify /api/app-info returns valid application metadata."""
    resp = client.get("/api/app-info")
    assert resp.status_code == 200
    data = resp.json()
    assert data.get("app_name") == "Swarify Music"
    assert data.get("platform") == "Android"
    assert "apk_available" in data
    assert data.get("pwa_available") is True

def test_velipomake_transliteration_stream():
    """Verify velipomake stream resolves via curated map and fuzzy transliteration."""
    from app import tokens_match_fuzzy, normalize_phonetic
    assert tokens_match_fuzzy("velipomake", "Vellipomaakey") is True
    assert normalize_phonetic("velipomake") == normalize_phonetic("vellipomaakey")

    # Verify stream route with -GydnFPTgus
    resp = client.get("/api/stream/-GydnFPTgus", headers={"Range": "bytes=0-1024"})
    assert resp.status_code == 206
    assert "audio/mp4" in resp.headers.get("content-type", "")

    # Verify stream route with title hint velipomake
    resp2 = client.get("/api/stream/sp_velipomake_test?title=velipomake", headers={"Range": "bytes=0-1024"})
    assert resp2.status_code == 206
    assert "audio/mp4" in resp2.headers.get("content-type", "")

def test_mella_mellaga_abcd_resolution():
    """Verify 'Mella Mellaga' (ABCD) resolves correctly without being hijacked by Varsham."""
    from app import resolve_saavn_stream, tokens_match_fuzzy, normalize_phonetic

    # Phonetic transliteration check
    assert tokens_match_fuzzy("mellaga", "mellagaa") is True
    assert normalize_phonetic("mella mellaga") == normalize_phonetic("mella mellagaa")

    # Dynamic Saavn candidate ranking test (without curated map override)
    res = resolve_saavn_stream("Mella Mellaga Full Video Song", expected_duration=249)
    assert res is not None
    assert res["duration"] == 243
    assert "3a4e7e11398bfa2ced4a94a851c4365d" in res["url"] or "1b41d7854366f2a3d13705df02a7b891" in res["url"]

    # Stream route test using video ID VQTx4eswiFY
    resp = client.get("/api/stream/VQTx4eswiFY", headers={"Range": "bytes=0-1024"})
    assert resp.status_code == 206
    assert "audio/mp4" in resp.headers.get("content-type", "")

    # Stream route test using title hint for Mella Mellaga
    resp2 = client.get("/api/stream/sp_mella_mellaga_test?title=Mella+Mellaga&duration=249", headers={"Range": "bytes=0-1024"})
    assert resp2.status_code == 206
    assert "audio/mp4" in resp2.headers.get("content-type", "")

def test_hey_idhi_nenena_resolution():
    """Verify 'Hey Idhi Nenena' (Solo Brathuke So Better) resolves to Sid Sriram's 254s track and not Amrutha (208s)."""
    from app import resolve_saavn_stream, tokens_match_fuzzy, normalize_phonetic, clean_song_title

    # 1. Phonetic transliteration check: idhi matches idi
    assert tokens_match_fuzzy("idhi", "idi") is True
    assert normalize_phonetic("hey idhi nenena") == normalize_phonetic("hey idi nenena")

    # 2. Pipe-separated cleaning check
    cleaned = clean_song_title("Solo Brathuke So Better | Hey Idi Nenena Video Song | Sai Dharam Tej | Nabha Natesh")
    assert "Hey Idi Nenena" in cleaned
    assert "Solo Brathuke So Better" in cleaned

    # 3. Dynamic Saavn stream resolution check (ensuring it never picks Amrutha 208s)
    res = resolve_saavn_stream("Hey Idhi Nenena", expected_duration=221)
    assert res is not None
    assert res["duration"] == 254
    assert res["duration"] != 208
    assert "4a7d7945db2b011e965a313352905f3c" in res["url"] or "77a599beb63b589021addb885288f612" in res["url"]

    # 4. Audio-info endpoint check for AmGn686QCI0
    info_resp = client.get("/api/audio-info/AmGn686QCI0")
    assert info_resp.status_code == 200
    info_data = info_resp.json()
    assert info_data["duration"] == 254
    assert "4a7d7945db2b011e965a313352905f3c" in info_data["audio_url"]

    # 5. Stream route test using video ID AmGn686QCI0
    resp = client.get("/api/stream/AmGn686QCI0", headers={"Range": "bytes=0-1024"})
    assert resp.status_code == 206
    assert "audio/mp4" in resp.headers.get("content-type", "")

    # 6. Stream route test using title hint for Hey Idhi Nenena
    resp2 = client.get("/api/stream/sp_hey_idhi_nenena_test?title=Hey+Idhi+Nenena&duration=221", headers={"Range": "bytes=0-1024"})
    assert resp2.status_code == 206
    assert "audio/mp4" in resp2.headers.get("content-type", "")


def test_official_only_search_filters():
    """Verify official owner detection and filtering out fan edits, slowed+reverb, covers, and status videos."""
    from app import is_unofficial_upload_title, is_official_youtube_owner

    assert is_unofficial_upload_title("Kesariya (Slowed + Reverb)", "Kesariya") is True
    assert is_unofficial_upload_title("Chuttamalle 8D Audio song", "Chuttamalle") is True
    assert is_unofficial_upload_title("Blinding Lights Nightcore Edit", "Blinding Lights") is True
    assert is_unofficial_upload_title("Paro WhatsApp Status", "Paro") is True
    assert is_unofficial_upload_title("Blinding Lights Acoustic Cover", "Blinding Lights") is True
    assert is_unofficial_upload_title("Kesariya — Brahmāstra", "Kesariya") is False
    assert is_unofficial_upload_title("Blinding Lights Remix", "Blinding Lights Remix") is False

    assert is_official_youtube_owner("The Weeknd", ["BADGE_STYLE_TYPE_VERIFIED_ARTIST"]) is True
    assert is_official_youtube_owner("Anirudh Ravichander - Topic", []) is True
    assert is_official_youtube_owner("TheWeekndVEVO", []) is True
    assert is_official_youtube_owner("Aditya Music Telugu", []) is True
    assert is_official_youtube_owner("Sony Music India", []) is True
    assert is_official_youtube_owner("Random Slowed Edits YT", []) is False


def test_search_returns_only_official_tracks():
    """Verify /api/search returns official releases and excludes fan edits / slowed+reverb."""
    resp = client.get("/api/search?q=Kesariya")
    assert resp.status_code == 200
    data = resp.json()
    results = data.get("results", [])
    assert len(results) > 0
    for trk in results:
        title_low = trk["title"].lower()
        assert "slowed" not in title_low
        assert "reverb" not in title_low
        assert "nightcore" not in title_low
        assert "status" not in title_low
        assert trk.get("official") is True






