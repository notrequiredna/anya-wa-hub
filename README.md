# anya-wa-hub

AS Cloud 15-Slot Multi-Device WhatsApp Bot Hub (AnyaBotV3 runtime, 5-hour auto-restart cycle).

- Supports up to **15 isolated WhatsApp devices** on a single runner with shared `node_modules`.
- Smooth pairing via **QR Code** and **8-digit Pairing Code**.
- All WhatsApp credentials and slot metadata are stored encrypted (`AES-256-GCM`) in `state/sessions.enc` using GitHub Actions secrets (`HUB_SESSION_KEY`, `HUB_RELAY_SECRET`, `HUB_GH_PAT`).
