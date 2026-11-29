# Invexiqs WMS preview launchers

The Windows installer creates a Start menu shortcut for Invexiqs WMS. The Android APK opens the same website in the device’s browser. Both launchers start at the warehouse dashboard and use the standard Invexiqs sign-in and permissions. The `/install` page also describes installing the web app on Windows, Android, iPhone, and iPad.

Run `python3 scripts/build-launchers.py` from the repository root with NSIS, a JDK, the Android SDK Platform 36, and Android SDK Build Tools 36 installed. Set these environment variables before running it.

| Variable | Value |
| --- | --- |
| `INVEXIQS_ANDROID_JAR` | Path to the Android SDK Platform 36 `android.jar` |
| `INVEXIQS_ANDROID_BUILD_TOOLS` | Path to the Android SDK Build Tools directory |
| `INVEXIQS_ANDROID_KEYSTORE` | Private path to the preview APK signing keystore |
| `INVEXIQS_ANDROID_KEY_ALIAS` | Alias of the preview signing key |
| `INVEXIQS_ANDROID_KEYSTORE_PASSWORD` | Signing password from the local secret store |
| `INVEXIQS_MAKENSIS` | Optional absolute path to the NSIS compiler |
| `INVEXIQS_ECJ_JAR` | Optional Eclipse Java compiler JAR when `javac` is unavailable |
| `INVEXIQS_LAUNCHER_ORIGIN` | Optional HTTPS site origin. Defaults to `https://invexiqs.com` |

Run `python3 scripts/build-launchers.py --windows-only` with NSIS to rebuild the public Windows download and its SHA-256 checksum. A combined build verifies the Android APK signature and saves the APK under `build/android-preview/` for local review. Use the same preview key and increase `versionCode` in `android/AndroidManifest.xml` when building an Android update. Store the key and its password outside the repository. Public signed Windows releases require an Authenticode signing identity. Native App Store or TestFlight distribution requires Apple signing and an Apple developer account.
