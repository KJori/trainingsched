# Changelog

## 2.3.0

- Phone app support: pair an Android phone under Settings → Phone app (QR code). The phone sends meal photos and gets the next 14 days of the plan.
- Port 8095 opens the phone API only, and only with a paired phone's token.
- Food (meal photos for now) can be switched on per person; photos show in the new Food tab.

## 2.2.0

- First version as a Home Assistant app.
- Each part (training, weight) can be switched on or off per person.
- Weight from a Home Assistant sensor, picked in the app.
- A profile can be linked to a Home Assistant user, so it opens for them by default.
