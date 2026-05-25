# Deploy Summary Memory With Real Accounts

The Cloudflare `trycloudflare.com` link is temporary. For a real link that friends can open any time, deploy this same app to a host.

## What Is Ready

- The app binds to `HOST=0.0.0.0` in production.
- User accounts and sessions are built in.
- Each account has private memories.
- Data can be stored outside the app folder with `DATA_DIR`.
- Docker config is included.
- Render blueprint config is included.

## Fastest Stable Option: Render

1. Put this project in a GitHub repo.
2. Go to Render and create a new Blueprint/Web Service from the repo.
3. Use the included `render.yaml`.
4. Render will build the Docker container and attach a persistent disk at `/data`.
5. The app gets a stable URL like:

   `https://summary-memory.onrender.com`

6. Share that URL with friends.
7. Each friend creates their own account.

## Important

Use a paid or always-on service if you want the link to never sleep or disappear. Free services may sleep after inactivity.

## Data

On hosted deployments, account and memory files are stored under:

`/data`

Locally, they still live under:

`data/`

## Run Locally

```bash
node server.js
```

## Run With Docker

```bash
docker build -t summary-memory .
docker run -p 4173:4173 -v summary-memory-data:/data summary-memory
```
