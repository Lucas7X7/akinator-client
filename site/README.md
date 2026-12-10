# akinator-client site

Static landing page for [akinator-client](https://github.com/Lucas7X7/akinator-client)
— features, protocol overview, getting-started snippets and the Used By section.
Deliberately no live game demo: a playable backend would need rate-limit/abuse
protection and a serverless budget, which belongs in a separate, hardened feature.

## Deploy (Vercel)

1. vercel.com → **Add New → Project** → import `Lucas7X7/akinator-client`
2. **Root Directory:** `site`
3. Framework Preset: **Other** (no build command; `index.html` is served as-is)
4. Deploy

## Deploy (GitHub Pages, alternative)

Serve the `site/` folder as your Pages publishing source
(Settings → Pages → Deploy from a branch → `main` → `/site`).

## Local preview

```bash
npx serve site        # or any static server
# or simply open index.html in a browser (npm stats fetch needs network)
```
