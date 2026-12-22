# Campus Connect on phones

Students and staff use the same website on a phone. There is no separate app to install or keep up to date.

**Add it to the Home Screen.** On Android, open the site in Chrome and choose *Install app* or *Add to Home screen*. On iPhone, open it in Safari, tap Share, then *Add to Home Screen*. It then opens full screen with its own icon.

**Attendance needs `https://`.** Browsers only give a website the camera and a protected device key on a secure address. A plain address such as `http://192.168.1.20:3000` opens, but students can't check in from it. `http://localhost:3000` works only on the computer that runs the app.

**Any network works.** Students can use any college Wi-Fi or mobile data. Nothing depends on the network address.

**How check-in protects against proxies.** The first time, the phone makes a key that can't be copied out of the browser, and the student confirms it with their password. Each check-in is signed with that key and answers a one-time question from the server, so a forwarded photo of the QR code isn't enough. Clearing the browser's data removes the key, and the replacement waits for the college's approval.

**What a website can't do.** It can't prove that a student is in the room, and it can't read a phone's hardware identity. If the college needs that, a React Native app can use the same API. See `docs/api-documentation.md`. That app isn't part of this project.

**Notifications** appear inside Campus Connect, and by email once a mail server is set up. Push notifications to a locked phone aren't built.
