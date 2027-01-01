<p align="center">
  <img src="docs/assets/icon.png" alt="Ikon Agung Twin" width="128" />
</p>

<h1 align="center">Agung Twin</h1>

<p align="center">
  🌐 <a href="README.md">English</a> · <strong>Bahasa Indonesia</strong>
</p>

<p align="center">
  <a href="https://github.com/agungdunggio/agung-twin/actions/workflows/ci.yml"><img src="https://github.com/agungdunggio/agung-twin/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/agungdunggio/agung-twin/releases"><img src="https://img.shields.io/github/v/release/agungdunggio/agung-twin" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white" alt="Node" />
  <img src="https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
</p>

Bot otomasi WhatsApp berbasis digital-twin pribadi menggunakan **Baileys v7**, **Google Gemini (`@google/genai`)**, dan **SQLite (`@libsql/client` + Drizzle ORM)**.  
Dirancang untuk membalas kontak whitelist dengan jeda manusiawi dan gaya ketik asli kamu — sambil tetap aman lewat auto-pause saat kamu membalas manual, kendali jarak jauh lewat *Note-to-Self*, dan eskalasi ketat untuk topik sensitif.

---

## Ringkasan Arsitektur

![Arsitektur Sistem agung-twin](docs/assets/architecture.svg)

## Fitur Utama

- **Smart Multi-Bubble Debounce + Presence Tracking**: Menunggu beberapa bubble masuk terkumpul (`12 detik` default) dan otomatis memperpanjang waktu tunggu saat lawan bicara masih `mengetik` / `merekam suara` (maksimal `60 detik`).
- **Pengiriman Manusiawi & Mode Respon**: Memilih jeda acak manusiawi (`fast`, `normal`, atau `slow` via `!mode`), menandai pesan terbaca (`read`), menampilkan indikator `mengetik` proporsional, default 1 bubble ringkas dengan quoted reply multi-konteks (`replyTo`), serta smart catch-up setelah pause berakhir.
- **Resolusi LID ↔ PN Baileys v7**: Otomatis memetakan JID `@lid` multi-device WhatsApp ke nomor `@s.whatsapp.net` pada whitelist.
- **Persona, Dialek & Profil Kedekatan**: Menggabungkan `config/persona.md` dan export chat WA (`.txt`) dengan `languageStyle` (`local` / `general` / `auto`) serta dua tingkat `closeness` (`close` lebih terbuka/santai vs. `normal`/`distant` singkat dan seperlunya).
- **Multimodal, View Once & Eskalasi Aman**: Memahami foto dan voice note (`≤ 10 MB`), mendeteksi media **View Once ("sekali lihat")** (termasuk stanza Linked Device yang tidak tersedia) tanpa mengarang balasan, mendukung `GEMINI_SAFETY_THRESHOLD` (default `OFF`) dengan eskalasi aman, serta mengirim alert eskalasi ke **WhatsApp *Note-to-Self*** dan notifikasi push **Telegram Bot** opsional.
- **Auto-Pause & Kendali Jarak Jauh**: Jika kamu membalas manual dari HP (termasuk media saja seperti stiker/foto/voice note), antrean bot langsung dibatalkan dan kontak tersebut di-pause otomatis; pesan kontak yang ditarik (`REVOKE`) saat masih di-buffer juga dibersihkan otomatis. Kendalikan bot kapan saja lewat WhatsApp *Note-to-Self* atau command Telegram 2 arah opsional (khusus `TELEGRAM_CHAT_ID`): `!status`, `!mode`, `!profile`, `!memories`, `!remember`, `!forget`, `!pause`, `!resume`, dan `!help`.
- **Pipeline AI Tahan Gangguan**: Dilengkapi retry otomatis untuk error sementara (`429`/`503`/`5xx`/jaringan), fallback model Gemini (`gemini-3-flash-preview` → `gemini-3.1-flash-lite` → `gemini-flash-latest`), fallback teks 100% gratis opsional (`Groq Free Tier` → `OpenRouter :free`), serta alert gangguan/kuota ke pemilik dengan cooldown 60 menit jika seluruh model gagal.

---

## Dokumentasi Lengkap

| Dokumen | Isi |
| :--- | :--- |
| [Arsitektur Sistem](docs/architecture.md) | Alur komponen, sequence diagram, state machine auto-pause, ERD database, dan keputusan arsitektur |
| [Tech Stack](docs/tech-stack.md) | Daftar runtime, library, antarmuka ekstensi, dan alasan pemilihannya |
| [Panduan Konfigurasi](docs/configuration.md) | Referensi `.env`, whitelist kontak, penyusunan persona, importer `.txt`, dan model Gemini |
| [Operasional & Deployment](docs/operations.md) | Alur development, Docker 24/7, command Note-to-Self, keamanan, dan troubleshooting |

---

## Setup Cepat

1. **Install dependencies**
   ```bash
   pnpm install
   ```

2. **Buat file konfigurasi lokal** *(semuanya otomatis ter-ignore oleh git)*
   ```bash
   cp .env.example .env
   cp config/persona.example.md config/persona.md
   cp config/contacts.example.json config/contacts.json
   ```
   Lalu isi:
   - `GEMINI_API_KEY` di `.env`
   - Kontak target (`628xxxx@s.whatsapp.net`) dan `styleNotes` di `config/contacts.json`
   - Profil persona & aturan eskalasi di `config/persona.md`

3. **(Opsional) Import gaya bahasa dari export chat WA (`.txt`)**
   ```bash
   pnpm import:wa -- --file ./data/imports/chat.txt --owner "Nama Kamu" --contact-id target-1
   ```

4. **Jalankan bot & tautkan WhatsApp**
   ```bash
   pnpm dev
   ```
   Scan QR code di terminal lewat **WhatsApp → Perangkat Tertaut (Linked Devices)**, lalu kirim `!status` di **Note-to-Self** untuk memastikan bot aktif.

---

## Menjalankan 24/7 dengan Docker

Pastikan `pnpm dev` lokal sudah dimatikan terlebih dahulu agar tidak bentrok memakai `./data/auth` yang sama:

```bash
docker compose up -d --build
docker compose logs -f
```

---

## Script & Pengujian

```bash
pnpm type-check   # Cek tipe TypeScript
pnpm test         # Jalankan unit test Vitest
pnpm build        # Compile ke dist/
```

---

## Alur Development & Aturan Kontribusi

- **`main`** adalah branch rilis yang diproteksi (hanya lewat PR, dilarang push langsung / force-push, wajib review pemilik).
- **`dev`** adalah branch integrasi & uji coba sebelum dirilis ke `main`.
- Setiap improvement atau bugfix dimulai dari **GitHub Issue**, dikerjakan di branch baru dari `dev`, lalu diajukan lewat **Pull Request** mengikuti template `/pr` (Summary, Evidence, Merge Danger).
- Lihat detail aturan di [AGENTS.md](AGENTS.md), [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), dan [SECURITY.md](SECURITY.md).

## Catatan Penggunaan

Ditujukan untuk produktivitas pribadi dan eksperimen yang bertanggung jawab. Hindari spam atau pesan massal tanpa izin, serta perhatikan ketentuan layanan WhatsApp sebelum digunakan di nomor utama.
