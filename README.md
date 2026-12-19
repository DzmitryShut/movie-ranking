# Мои фильмы

A personal app for remembering and ranking the films I've seen. Pick a director or an actor and swipe their films right or left: seen or not. Then swipe the seen ones the same way: liked or not. The liked ones get their places from "which is better?" pairs, where you swipe towards the better film.

Live at <https://dzmitryshut.github.io/movie-ranking/>. It is a static page with no server and no build step.

## Data and keys

Nothing personal lives in this repository. Each device keeps its own data:

- **TMDB key:** you paste your own [free key](https://www.themoviedb.org/settings/api) on first launch. It stays in that browser's `localStorage`.
- **Marks and ranking:** kept in `localStorage`. With sync turned on in the settings, they are also stored in a private gist on your own GitHub account, using a token with only the `gist` scope. That token also stays in the browser.

If two devices change data before they can sync, each film keeps its latest answer and the newer device's ranking wins. Liked films ranked only on the other device go back to waiting for comparisons.

## Home server

The same app can also run on a home computer and be reached only from your own devices over [Tailscale](https://tailscale.com). Opened that way, it keeps the data in one file on that computer and needs no GitHub token.

```sh
node server.js                          # http://127.0.0.1:8417, data in %LOCALAPPDATA%\movie-ranking
tailscale serve --bg http://127.0.0.1:8417
```

The server listens only on `127.0.0.1`; `tailscale serve` publishes it over HTTPS at `https://<machine>.<tailnet>.ts.net`, reachable only inside your tailnet. `PORT` and `DATA_DIR` override the defaults. The first copy of the data each day is kept in `backups` next to it, for the last 30 days.

Each device still keeps a copy in `localStorage` and catches up when the server is reachable again.

## Tests

```sh
node --test
```

## Attribution

This product uses the TMDB API but is not endorsed or certified by TMDB.
