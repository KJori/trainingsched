# Phone API

What the Android app ([KJori/trainingsched-android](https://github.com/KJori/trainingsched-android)) and the server say to each other. The phone works offline first: it keeps photos and the last plan it got, and talks to the server when it can reach it.

## Reaching the server

The phone gets one or more addresses when it's paired, in order of preference, for example the Home Assistant machine on the home network (`http://192.168.1.10:8095`) and a public address. It tries them in that order and uses the first that answers.

- **Home Assistant app:** the app opens port 8095 on the Home Assistant machine (it can be changed or switched off on the app's Network settings). On that port only `/api/phone/...` answers, and only with a phone's token; everything else still goes through Home Assistant only.
- **Docker behind Pangolin (or another proxy with a login):** the proxy has to let `/api/phone/*` through without its login, for example with a Pangolin rule that bypasses authentication for that path. The phone's token is the protection there.

Plain `http://` is only used for private network addresses (192.168.x, 10.x, 172.16–31.x, `.local`, and WireGuard's ranges, which are also private). For anything else the phone requires https.

## Pairing

In the web page, **Settings → Phone app → Pair a phone** creates a device for that person and shows a QR code once. It holds a link:

    trainingsched://pair?c=<base64url of JSON>
    {"v":1,"name":"<person>","urls":["http://192.168.1.10:8095"],"token":"<43 characters>"}

Scanning the code with the camera opens the app. The link can also be pasted into the app. The server keeps only a hash of the token. **Remove** next to a device revokes it at once.

## Calls

Every call sends `Authorization: Bearer <token>`. A missing or wrong token gets `401`, and too many failures from one address in a minute get `429`.

`GET /api/phone/v1/hello` → `{ "person": "Sam", "version": "2.3.0" }`. Used to test an address.

`GET /api/phone/v1/plan` → the plan for the next 14 days, so the phone has the right day even after days offline:

    { "person": "Sam", "generatedAt": "2027-01-05T07:10:00Z", "training": true,
      "days": [ { "date": "2027-01-05", "rest": false,
                  "items": [ { "sport": "run", "type": "easy", "min": 35,
                               "text": "Easy run 35 min. Easy enough to talk, heart rate under 150",
                               "why": "" } ] } ] }

Today's items take the morning check into account; later days show the plan as it stands. `training: false` means the person doesn't keep track of training (`days` is then empty).

`POST /api/phone/v1/photos`, with a JPEG as the request body and these headers:

- `Content-Type: image/jpeg`
- `X-Photo-Id`: the phone's own id for the photo, 8–64 characters of `A-Za-z0-9-`. Sending the same id again changes nothing, so a retry after a dropped connection is safe.
- `X-Taken-At`: when the photo was taken, ISO 8601 with offset.

The answer is `201 {"id":…,"new":true}`, or `200 {"id":…,"new":false}` when the photo was already there. The limit is 12 MB, and the body must start like a JPEG (`FF D8 FF`).

The photo then shows in the person's **Food** tab.
