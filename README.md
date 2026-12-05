# agung-twin

Personal digital-twin WhatsApp automation bot.  
Membalas chat dari kontak whitelist secara natural seperti pemilik akun asli: menunggu lawan bicara selesai mengetik semua bubble, jeda acak manusiawi 10–30 detik dengan status `read` + `typing`, paham foto & voice note, punya memori jangka panjang, dan otomatis mundur saat pemilik akun membalas manual.

## Fitur Utama

- **Smart Debounce + Presence Tracking**: Menunggu ~12 detik (dan memperpanjang otomatis saat kontak masih `sedang mengetik...` / `merekam suara`, maksimal 60 detik) sampai semua bubble terkumpul.
- **Human-like Delivery (10–30 detik)**: Delay acak di rentang `REPLY_DELAY_MIN_MS`–`REPLY_DELAY_MAX_MS`, mark-as-read, indikator `composing` proporsional, dan pemecahan balasan menjadi 1–3 bubble pendek.
- **Persona + Import Chat WA (`.txt`)**: Pelajari gaya ketik asli dari export chat WhatsApp + file `config/persona.md`.
- **Multimodal + Eskalasi Aman**: Bisa membaca foto & mendengar voice note lewat Gemini (`@google/genai`). Untuk topik sensitif/janji/uang/telepon masuk, bot melapor ke WhatsApp *Note to Self* pemilik akun dan tidak mengarang jawaban.
- **Auto-Pause & Kontrol Note-to-Self**: Kalau pemilik akun membalas manual dari HP, bot otomatis membatalkan antrean & pause sementara untuk kontak tsb.

## Struktur Project

```text
agung-twin/
├── config/
│   ├── contacts.example.json
│   └── persona.example.md
├── src/
│   ├── ai/          # Abstraksi LLM + Gemini provider + prompt builder
│   ├── channels/    # Channel-agnostic interface + WhatsApp Baileys adapter
│   ├── cli/         # CLI importer export chat WA (.txt)
│   ├── config/      # Env validation, logger, loader kontak
│   ├── core/        # Debouncer, human sender, control service, orchestrator
│   ├── db/          # Drizzle ORM + SQLite (@libsql/client)
│   └── importers/   # Parser export chat WhatsApp
└── tests/           # Unit tests (Vitest)
```

## Setup Cepat

1. **Install dependencies**
   ```bash
   pnpm install
   ```

2. **Buat file konfigurasi**
   ```bash
   cp .env.example .env
   cp config/persona.example.md config/persona.md
   cp config/contacts.example.json config/contacts.json
   ```
   Lalu isi:
   - `GEMINI_API_KEY` di `.env`
   - Nomor target (`628xxxx@s.whatsapp.net`), nama, dan catatan gaya di `config/contacts.json`
   - Detail persona & aturan pribadi di `config/persona.md`

3. **(Opsional) Import gaya bahasa dari export chat WA (`.txt`)**
   ```bash
   pnpm import:wa -- --file ./chat-export.txt --owner "Nama Kamu" --contact-id target-1
   ```

4. **Jalankan bot & scan QR WhatsApp**
   ```bash
   pnpm dev
   ```
   Scan QR code yang muncul di terminal lewat **WhatsApp → Linked Devices**.

## Menjalankan di Docker (24/7)

Pastikan sudah pernah scan QR di `./data/auth` (atau jalankan `docker compose up` dan lihat QR di `docker compose logs -f`):

```bash
docker compose up -d --build
```

## Command Kontrol via WhatsApp (Note to Self)

Kirim pesan ke chat nomor kamu sendiri (*Message Yourself / Note to Self*):

- `!status` — Cek status bot & sisa waktu pause tiap kontak
- `!pause` — Pause semua auto-reply secara global
- `!pause 60` — Pause semua kontak selama 60 menit
- `!pause target-1 30` — Pause kontak tertentu selama 30 menit
- `!resume` — Aktifkan kembali semua auto-reply
- `!help` — Tampilkan daftar command
