# Health & Training

## Getting started

1. Open **Health** in the sidebar and add a person.
2. Under **Settings**, choose what to keep track of: training, weight, or both.
3. **This is me** links the profile to your Home Assistant user, so it opens for you by default.

## Weight

Choose **a Home Assistant sensor** as the source and press **Find weight sensors**. The app lists sensors measured in kg, lb, st or g (or marked as a weight), with a value a person could weigh. It then reads the sensor's history every 30 minutes and keeps the last reading of each day. A weight typed in by hand always counts.

## Training

Each person pastes their own Garmin key (Garmin Connect on the web → Settings → Personal API Key). The coach is set up once for everyone, under **Settings → Coach**. The repository's README explains how the plan works.

## Phone app

The Android app ([KJori/trainingsched-android](https://github.com/KJori/trainingsched-android)) takes a meal photo with one tap and shows the plan. Both are kept on the phone until it reaches Home Assistant.

1. Under **Settings → Phone app**, fill in the address the phone uses to reach this machine: `http://<Home Assistant's IP>:8095` at home. Add a second address if you reach home over WireGuard with a different one.
2. Press **Pair a phone** and scan the QR code with the phone's camera.

Port 8095 answers only the phone API, and only with a paired phone's token. You can change it or switch it off on this app's **Network** settings. **Remove** next to a phone unpairs it at once.

## Who can see what

Everyone with a Home Assistant login can open the app and every profile in it: it is meant for one household. The app only answers through Home Assistant: nothing else on your network can reach it.

## Backups

The app's data is in Home Assistant's backups, except the API keys (Garmin, the coach). Paste those in again after a restore.
