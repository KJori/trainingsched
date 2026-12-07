# How it fits together

## One image, two ways to run it

The same image runs as a Home Assistant app and as a plain Docker container. It detects which one it is from the environment.

| | Home Assistant app | Docker |
|---|---|---|
| Detected by | `SUPERVISOR_TOKEN` is set | it isn't |
| Who can connect | only Home Assistant's ingress gateway (`172.30.32.2`), plus the local health check | anyone who reaches the port: put an authenticating proxy in front |
| Who is using it | ingress names the Home Assistant user (`X-Remote-User-Id`, `-Display-Name`), trusted only from the gateway | unknown |
| Home Assistant data | through the Supervisor (`http://supervisor/core/api`), no setup | an address and a long-lived access token saved in Settings |
| Data | `/data` (the app's own folder, in Home Assistant's backups except `secrets.json`) | the `/data` volume |

`trainingsched/` is the app folder Home Assistant reads (config, docs, icon). Its Dockerfile starts from the published image (`ghcr.io/kjori/trainingsched:<version>`), adds the labels Home Assistant asks for and runs as root, because the Supervisor mounts `/data` owned by root. A release: raise the version in `package.json`, `trainingsched/config.yaml` and the `FROM` line (a test checks they match), add a CHANGELOG entry and push to main. The first build of a new version publishes `ghcr.io/kjori/trainingsched:<version>` and never overwrites it afterwards; Home Assistant then offers the update. Until that build is done (a few minutes), installing the new version fails, so wait for the green check before updating in Home Assistant.

Because ingress serves the page under `/api/hassio_ingress/<token>/`, the page uses relative addresses only (a test checks this). Requests that change something must come from the page itself: a request marked cross-site by the browser without the page's `X-TS` header is refused.

## Parts

Each person chooses what to keep track of: **training**, **weight**, and later **food**. The page shows only the tabs and cards of the parts that are on; the server stores everything the same way regardless.

## Data

One JSON file (`store.json`): a `people` collection, and per person `people/<id>/activities`, `checkins`, `events`, `adjustments`, `weights` and `coach`. Keys (Garmin per person, the coach model's, Home Assistant's in Docker) live in `secrets.json` (mode 600). They're never sent to the page or included in exports. The page gets live updates over server-sent events (`/api/live`).

## Training

- **Plan:** `shared/plan.js` makes the plan. It's one file of pure functions, used by the server (the coach's data, tests) and the page. The README lists its rules; `test/plan.test.js` checks each one.
- **Garmin:** `server/garmin.js` uses Garmin's official Personal API. A per-person key is exchanged for a 24-hour token, then it reads the activity list and the original FIT files. `server/files.js` reads FIT (also inside Garmin's zip), GPX and TCX, and keeps heart-rate and power histograms, so the hard zone can be worked out again when settings change.
- **Coach:** `server/coach.js` builds the coach's view of the data and checks every suggestion it makes. `server/llm.js` talks to Claude, Mistral or Ollama (Ollama through its own `/api/chat`, so the context window can be raised).

## Weight

Weights come typed in, from Garmin, or from a Home Assistant sensor (`server/ha.js`). For a sensor, the app lists sensors with a weight unit or device class and a value a person could weigh. It then reads the chosen one's history every 30 minutes, keeping the last reading of each day, in kg. For each day one weight counts: typed in beats the chosen source, which beats any other. The page shows a 7-day average and its change over four weeks, because a single reading swings by a kilo.

## Phone app

[docs/PHONE-API.md](PHONE-API.md) describes how the phone app and the server talk. In short:

- **Pairing:** a QR code with a link that holds the server's addresses and a token. The server keeps a hash of the token.
- **What the phone gets:** the next 14 days of the plan, so it shows the right day offline.
- **Photos:** each one carries the phone's own id, so a retry never stores it twice. Photos are kept in `/data/photos/<person>/`.
- **Access as a Home Assistant app:** port 8095 is opened for the phone, and the access rule lets only `/api/phone/*` through on it.

## Next

- **Food:** meal photos matched against the household's Picnic products, through Picnic Desk.
