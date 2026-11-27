# StikerSuara — Pembuat Stiker WhatsApp Bersuara

Buat stiker WhatsApp bersuara dari gambar, GIF animasi, atau video.
Upload media + suara, potong klip (maks. 5 detik), atur teks & efek,
lalu export jadi **MP4 (H.264/AAC)** yang siap dimasukkan ke WhatsApp
lewat *Stiker → Buat (+)*.

**100% lokal di browser** — tidak ada file yang diupload ke server.
Semua proses (preview, rekam, convert MP4) jalan di perangkat pengguna.

## Fitur (v1)

- Upload gambar (PNG/JPG/WebP), GIF animasi, atau video (MP4/MOV/WebM, maks. 25 MB)
  lewat klik, drag & drop, atau paste.
- Suara: upload MP3/WAV/OGG/M4A, ekstrak audio dari video, atau rekam dari mic.
- Trim klip (mulai/akhir), durasi output dibatasi maks. 5 detik (batas stiker WA).
- Crop/posisi gambar (mode isi-penuh / muat-semua, zoom, geser), teks overlay
  (teks, posisi, warna, ukuran), blur latar.
- Pengaturan suara: volume + boost (s.d. 200%), speed/pitch (0,5–2×),
  fade in/out, audio offset (geser sinkronisasi).
- Preview video + audio tersinkron, lalu export MP4 untuk stiker WA.
- Kalau convert MP4 gagal (mis. mesin convert tidak bisa dimuat), tersedia
  fallback download WebM dengan penjelasan.

## Cara kerja teknis

- HTML/CSS/JS murni, tanpa build step dan tanpa framework berat.
- Canvas 512×512 direkam dengan `MediaRecorder` (WebM), lalu di-transcode ke
  MP4 memakai [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg) v0.12
  **single-thread core** dari CDN — core ini jalan **tanpa COOP/COEP**,
  jadi cocok untuk GitHub Pages.
- Efek audio (volume, fade, offset, speed) diterapkan lewat Web Audio API
  saat preview & rekaman, sehingga hasil export konsisten dengan preview.
- Semua path relatif (`./`), jadi aplikasi jalan di subpath repo GitHub Pages
  (`https://<username>.github.io/<repo>/`).

## Deploy ke GitHub Pages

1. Buat repository baru di GitHub (mis. `stikersuara`), boleh public.
2. Upload semua file di folder ini ke repo (`index.html`, `styles.css`,
   `app.js`, `README.md`) — lewat web GitHub (Add file → Upload files)
   atau lewat git:
   ```bash
   git init
   git add .
   git commit -m "StikerSuara v1"
   git branch -M main
   git remote add origin https://github.com/<username>/stikersuara.git
   git push -u origin main
   ```
3. Di repo GitHub, buka **Settings → Pages**.
4. Pada **Build and deployment → Source**, pilih **Deploy from a branch**,
   lalu pilih branch **main** dan folder **/ (root)**. Klik **Save**.
5. Tunggu 1–2 menit. Aplikasi bisa dibuka di
   `https://<username>.github.io/stikersuara/`.

Catatan:

- Aplikasi butuh koneksi internet saat pertama kali export, karena mesin
  convert (ffmpeg.wasm, ±30 MB) diunduh dari CDN saat itu. Setelah itu
  mesin tersimpan di cache browser.
- Buka lewat `https://` (GitHub Pages) atau `http://localhost` — jangan
  lewat `file://` langsung, karena beberapa fitur (mis. worker ffmpeg)
  bisa dibatasi browser.
- Browser yang disarankan: Chrome / Edge / Firefox terbaru (desktop &
  Android). Safari mendukung sebagian fitur; MediaRecorder di Safari
  masih terbatas.

## Mengetes secara lokal

```bash
cd stiksound
python3 -m http.server 8000
# buka http://localhost:8000 di browser
```

Alur yang dites: buka halaman (tanpa error JS) → upload gambar contoh →
upload audio contoh → putar preview → export MP4 (atau WebM bila convert
gagal) → unduh hasil.

## Rencana v2

- **Galeri publik** (hasil stiker bisa dilihat & diunduh pengguna lain) —
  butuh backend, mis. Supabase atau Firebase (storage + database).
- Template stiker & suara bawaan.
- Mode "stiker pack" (beberapa stiker sekaligus).
- Dukungan stiker WebP statis (tanpa suara) sebagai opsi export kedua.
