# Security Policy

## Protecting Sensitive Local Data

**Agung Twin** handles personal WhatsApp sessions, contact identifiers, and AI API keys. Keep these files strictly local and **never** commit them:

- `.env` (contains `GEMINI_API_KEY`)
- `data/auth/` (contains WhatsApp multi-device session credentials)
- `data/agung-twin.db` & `data/style-samples/` (conversation history & style samples)
- `config/contacts.json` & `config/persona.md` (personal contacts & persona)

## Reporting a Vulnerability

If you discover a security or privacy issue in this repository:

1. **Do not** open a public GitHub Issue with exploit details or sensitive data.
2. Report it privately via **GitHub Security Advisories** (`Security → Advisories → Report a vulnerability`) on `agungdunggio/agung-twin`.
3. Include steps to reproduce and potential impact so it can be patched promptly.
