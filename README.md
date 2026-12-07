# trainingsched

A household health app, self-hosted: a Home Assistant app or a Docker container. Each person chooses what to keep track of:

- **Training:** sessions from Garmin, a weekly plan made by rules built to keep you training without getting injured, and a coach (Claude, Mistral or a local Ollama model) that explains the plan but can't add load.
- **Weight:** typed in, from Garmin, or from a Home Assistant sensor such as a smart scale.

- **Food:** meal photos from the Android app ([KJori/trainingsched-android](https://github.com/KJori/trainingsched-android)), which takes them with one tap and keeps them on the phone until it reaches the server. Recognising what's in them, matched against your Picnic products, is next.

The phone app also shows the plan offline. How it talks to the server: [docs/PHONE-API.md](docs/PHONE-API.md). The overall design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

It has no dependencies beyond Node.

## How the plan works

A plan that grows faster than your tendons and joints can adapt gets you hurt, however fit your heart and lungs are. So the rules decide the load, never a goal date and never the AI:

- **Growth from what was planned and done.** A sport grows at most 10% a week, and only when last week was at least 80% done. Doing more than planned doesn't raise next week. Doing much less steps it back a little. Running is planned in minutes, not kilometres.
- **Every third week is about 30% lighter.**
- **At most one hard session a week**, and never on the day before or after a long session. None in the lighter week, and none after a week that already had two. An "easy" session that spent 8 minutes or more in the hard heart-rate zone counts as that week's hard session.
- **Runs never fall on back-to-back days.** At least one full rest day a week.
- **Pain beats the plan.** You list your sore spots and which sports load them. You rate them 0–10 in a short morning check and after each session:
  - 2/10 or less, gone by the next morning: fine. Two weeks like that (and at least two check-ins) is what lets a sport grow.
  - 3–4/10, or anything the next morning: the sport holds and stays easy. Today's session turns easy and shorter.
  - 5/10 or more, 3/10 or more the next morning, or a warning sign (swelling, locking, giving way, pain at night, limping): the sport stops and today's session becomes rest. After several bad days, the app says to see a physio or GP.
  - When it settles, the sport restarts at about 60% of where it was.
- **Events cap and taper, they never speed things up.** An event (say a 15 km trail run) caps the long run at what the event needs, adds a lighter taper week, the race week and a recovery week. The app shows whether the event is reachable at the safe pace. If it isn't, it says so, rather than pushing harder.

The rules live in [`shared/plan.js`](shared/plan.js), one file used by both the server and the page, and the tests in [`test/plan.test.js`](test/plan.test.js) check each of them.

## The coach

The coach can be Claude (Anthropic API), Mistral (API), or a model running on your own machine through Ollama. Choose under Settings → Coach, then press **Test**: it checks the connection and whether the model can make suggestions (some small local models can't use tools; they still answer, but can't propose changes).

It gets the plan, the reasons behind it, the last four weeks, sore-spot status and recent sessions with their check-ins. It writes a weekly review and answers questions. Its only lever is a suggestion to hold or ease a week, which you accept or reject. The server refuses anything that would add load, whatever the model sends. It's told not to give in when asked for more, and never to treat doing less as failure. The plan works without a coach.

- **Claude**: an API key from console.anthropic.com. API use is billed separately from a Claude subscription.
- **Mistral**: an API key from console.mistral.ai. The default model is `mistral-medium-latest`; **List models** shows what your account can use.
- **Ollama**: the container reaches Ollama on the same machine at `host.docker.internal:11434` (or set another address). Use a model with tool support, such as qwen3 or llama3.1. The app asks for a 16k context window (`OLLAMA_NUM_CTX`), because the coach reads several thousand tokens of training data. Small models are noticeably weaker at judging pain notes.

## Garmin

Garmin's official Personal API, with no password and nothing unofficial: each person makes a key in Garmin Connect on the web under **Settings → Personal API Key → Create Key**, and pastes it into their profile.

The server checks the key, pulls the last eight weeks, then new sessions every 30 minutes. It downloads each session's original FIT file for heart-rate and power detail, and also pulls weight if you log it in Garmin. Keys expire after the period you chose (up to a year); Garmin emails you before that, and the app shows an error until you paste a new one. You can also drop in .fit, .gpx or .tcx files, and log sessions without a recording (climbing, say) by hand.

## Install as a Home Assistant app

1. In Home Assistant go to **Settings → Apps → Install app**, open the three-dots menu, choose **Repositories** and add `https://github.com/KJori/trainingsched`.
2. Install **Health & Training**, turn on **Show in sidebar** and start it.
3. Open **Health** in the sidebar and add a person.

It answers only through Home Assistant, reads sensors without any setup, and can link each profile to a Home Assistant user so it opens for them. Since Home Assistant decides who gets in, anyone with a login there can open every profile: it's meant for one household.

## Install with Docker

```yaml
services:
  trainingsched:
    image: ghcr.io/kjori/trainingsched:latest
    restart: unless-stopped
    environment:
      TZ: Europe/Amsterdam
    volumes:
      - trainingsched:/data
volumes:
  trainingsched:
```

[`docker-compose.yml`](docker-compose.yml) has the same with a Pangolin network. **The app has no login of its own**: only expose it through a proxy that adds one (Pangolin with auth, Authelia, Tailscale…).

To read Home Assistant sensors from Docker, save your Home Assistant address and a long-lived access token under **Settings → Home Assistant**.

Then open it, add a person, and under **Settings**:

1. Fill in max and resting heart rate (and FTP if you ride with power), so the app can tell easy from hard.
2. Pick sports and days, at least one rest day, and a **start** for each sport: what you can do now without pain, not what you'd like to do.
3. Add sore spots, even old ones that still talk to you.
4. Paste the Garmin key, and pick a coach model.
5. Optionally add an event, or import an export from the earlier version of this app.

Keys are stored in `/data/secrets.json` (mode 600). They're never sent to the page and never included in exports.

## Develop

```sh
npm test          # rules, file parsing, the three model APIs, and the server against fake Garmin and model servers
npm start         # http://localhost:8080, data in ./data
```

`GARMIN_BASE_URL`, `ANTHROPIC_BASE_URL`, `MISTRAL_BASE_URL` and `OLLAMA_BASE_URL` point the server elsewhere (the tests use this). `GARMIN_SYNC_MINUTES` and `GARMIN_BACKFILL_DAYS` change the sync. See [`.env.example`](.env.example).

This app helps you train consistently. It doesn't diagnose anything: pain that doesn't settle needs a physio or a doctor.
