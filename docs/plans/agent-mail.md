# Agent mail – plán

Stav k 3. 12. 2026: **fáze 1 hotová a ověřená end-to-end.** Fáze 2 čeká na zadání.

## Cíl
AI agent má vlastní adresu `agent@ai.jakubbittner.cz`, bez přístupu do Gmailu.
Fáze 1 = příjem a čtení přes MCP. Fáze 2 = odesílání (jen na allowlist) + volitelný filtr v Gmailu.

## Rozhodnutí (odpovědi Kuby, 2. 12. 2026)
| Otázka | Rozhodnutí |
|---|---|
| MCP klient | Claude Desktop (primárně) i Claude Code → **OAuth** (Desktop custom connector OAuth vyžaduje) |
| Neznámí odesílatelé | **Karanténa**, kterou MCP nevidí; automatické mazání po 30 dnech |
| Allowlist | zatím jen `owner@example.com` |
| Šifrované výpisy | ukládají se beze změny, dešifruje agent lokálně, server heslo nikdy nemá |
| Workers plán | **Free** |
| R2 | není zapnuté → přílohy a původní .eml v **Workers KV** |
| URL MCP | `https://mcp.ai.jakubbittner.cz/mcp` |
| Secrety | zadává Kuba sám (dashboard nebo `wrangler secret put`), Claude je nevidí |
| Hlavní doména | SPF `-all` + DMARC `p=reject` (nikdo za ni nesmí posílat) |
| Retence | inbox bez limitu, karanténa 30 dní |

## Architektura
```
Odesílatel ──SMTP──▶ Cloudflare Email Routing (MX ai.jakubbittner.cz)
                         │ pravidlo: agent@ai.jakubbittner.cz → Worker agent-mail
                         ▼
   Worker agent-mail  email()   src/ingest.ts
     1. jiný příjemce než agent@ → reject
     2. raw .eml → KV (BLOBS) jako první, nic se neztratí
     3. postal-mime parse
     4. src/sender.ts: inbox jen když From je na allowlistu
        AND první Authentication-Results od mx.cloudflare.net má dmarc=pass
        AND doména envelope sendera odpovídá doméně From; jinak quarantine
     5. metadata + text → D1, přílohy → KV, detekce hesla (PDF /Encrypt, ZIP flag, OLE)
     6. nic nespouští, nepřeposílá, neodpovídá; loguje jen metadata
   Worker agent-mail  fetch()   src/index.ts
     OAuthProvider (@cloudflare/workers-oauth-provider 1.4)
       /authorize  consent stránka (per klient, nejde zarámovat ani podvrhnout) → GitHub login
       /callback   pustí jen GitHub id z `OWNER_GITHUB_ID` (config), GitHub token se neukládá
       /oauth/token, /oauth/register (DCR), CIMD, discovery
       /mcp        jen s platným access tokenem (scope mail:read)
     MCP (agents createMcpHandler, @modelcontextprotocol/server 2.4)  src/mcp.ts
       list_emails (archiv skrytý, `archive: include|only`), read_email, get_attachment, archive_email (scope mail:archive)
       všechny dotazy natvrdo WHERE folder='inbox'; obsah obalený <untrusted-email-content>
   Worker agent-mail  scheduled()  denně 03:17 UTC: smaže karanténu starší 30 dní a archiv starší 30 dní od archivace
```

### Úložiště
- **D1** `agent-mail` (`46582b00-…`): `emails`, `attachments`, `allowlist` (migrations/0001_init.sql).
- **KV** `agent-mail-blobs`: `raw/<id>.eml`, `att/<id>-<n>`. Free: 1 GB, 1000 zápisů/den, max 25 MiB/hodnota.
- **KV** `agent-mail-oauth`: stav OAuth (tokeny jen jako hashe, props šifrované).

### Správa (jen Kuba, přes vlastní wrangler login)
`npm run admin -- quarantine | release <id> | archived | unarchive <id> | delete <id> (trvale, i KV) | allow <adresa|@doména> | disallow … | allowlist`

## DNS (stav po změnách 2. 12. 2026)
- `jakubbittner.cz` TXT `v=spf1 -all` (přidal Kuba)
- `_dmarc.jakubbittner.cz` TXT `v=DMARC1; p=reject; sp=reject` (přidal Kuba, platí i pro `ai.`)
- `ai.jakubbittner.cz` MX route1/2/3.mx.cloudflare.net + TXT `v=spf1 include:_spf.mx.cloudflare.net ~all` (Email Routing)
- `cf2024-1._domainkey.jakubbittner.cz` DKIM (přidal Email Routing). Routing na hlavní doméně je „misconfigured“
  (nemá MX), takže hlavní doména poštu nepřijímá – tak to má být.

## Známá omezení
- Workers Free: 10 ms CPU na zprávu. Velké přílohy mohou parsování přetáhnout; raw .eml je ale uložený dřív.
- DMARC ověřuje doménu, ne konkrétní schránku. U `@gmail.com` to stačí (Gmail nedovolí podvrhnout From),
  u doménových záznamů allowlistu (`@firma.cz`) může projít kdokoli z té domény.
- `get_attachment` vrací max 10 MB (base64).

## Fáze 2 – co říká dokumentace (ověřeno 2. 12. 2026)
- Odesílání na **ověřené cílové adresy** (Email Routing → Destination addresses) je zdarma na každém plánu
  a nepočítá se do kvót. Ověření `owner@example.com` tedy pokryje allowlist bez Workers Paid.
- Odesílání na cizí adresy: onboarding domény do Email Sending (Workers Paid), přidá `cf-bounce` MX/SPF/DKIM.
- `send_email` binding + kontrola allowlistu v kódu (dvojitá pojistka).

## Postup
- [x] Odpovědi na otázky
- [x] Repo `rexcze/agentic-mail`
- [x] Worker + D1 + KV, unit testy (17), lokální simulace e-mailů (inbox / spoof / neznámý / jiný příjemce)
- [x] MCP server + OAuth, lokální test nástrojů (karanténa nedostupná)
- [x] DNS + Email Routing pro subdoménu
- [x] D1 migrace na produkci, KV, workers.dev subdoména
- [x] Nasazení přes Workers Builds (push do `main` = deploy)
- [x] GitHub OAuth App + secret `GITHUB_CLIENT_SECRET` (client id je veřejný, ve `wrangler.jsonc`)
- [x] Pravidlo `agent@ai.jakubbittner.cz` → Worker
- [x] Claude Desktop připojen (OAuth přes claude.ai CIMD klienta)
- [x] E2E 2. 12.: mail z owner@example.com → inbox (dmarc=pass, 4 přílohy); agent ho vypsal, otevřel i stáhl přílohu
- [x] E2E 3. 12.: mail z cizí adresy → quarantine („sender not on allowlist“), agent ho nevidí

## Poznámky z nasazení
- Consent stránka nesmí mít CSP `form-action 'self'`: prohlížeč pak zablokuje redirect na GitHub po POST.
- V dashboardu zůstal nepoužívaný secret `ALLOWED_GITHUB_ID`; kód používá `OWNER_GITHUB_ID` z configu. Lze smazat.
- Cloud prostředí Clauda nemá síťový přístup na `*.workers.dev`; ověřování jde přes Cloudflare API (D1, logy).
