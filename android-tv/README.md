# r_flix for Android TV

A thin full-screen WebView around your r_flix server (the Tailscale HTTPS address).
It shows up in the Android TV / Google TV launcher with a banner, and the remote works
(D-pad navigates, OK selects, Back goes back; in the player Back closes menus then leaves the video).
The web app does all the work, so updating r_flix updates the TV app too.

## Build the APK

Needs JDK 17+, the Android SDK (platform 34, build-tools 34.0.0) and Gradle 8.x.
Point `ANDROID_HOME` at the SDK (or write `sdk.dir=...` in `local.properties`), then:

```bash
cd android-tv
gradle assembleRelease -PrflixUrl=https://rflix.<your-tailnet>.ts.net
# -> app/build/outputs/apk/release/app-release.apk
```

### Home or away: automatic

The app knows two addresses and picks one each time it starts (and when the network changes):

1. **Home address** (`-PrflixLocalUrl=http://<pi-ip>:8080`): tried first, with a 1.5 s check. If the Pi answers you are on the home network, so no Tailscale is needed.
2. **Tailscale address** (`-PrflixUrl=https://rflix.<tailnet>.ts.net`): used when the home address doesn't answer.
3. If neither answers, a dialog says so and offers **Retry**, **Open Tailscale** (launches the Tailscale app on the TV) and **Settings**.

Both can also be typed on the TV: press **Menu** (outside the player) to change them. Leave the home address empty to always use Tailscale. Give the Pi a fixed address in your router (a DHCP reservation) so the home address doesn't change.
You sign in separately on each address (browsers keep logins per address).

Leave `-PrflixUrl` off and the app asks for the address on first launch (press **Menu** on the remote to change it later).
The release build is signed with the standard debug key, which is fine for sideloading;
pass `-PrflixKeystore= -PrflixKeystorePassword= -PrflixKeyAlias=` to use your own.

## Sideload

Enable developer options on the TV, then either:

```bash
adb connect <tv-ip>:5555
adb install -r app-release.apk
```

or copy the APK to a USB stick / use "Send files to TV" and open it with a file manager (allow "install unknown apps").
The TV must be signed in to Tailscale, or reach the server on your LAN.
