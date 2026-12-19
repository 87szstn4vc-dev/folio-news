# The Morning Folio

A 2012 print-magazine-style news site for **Sport, Culture, Legal and Forex**.
Every hour, a GitHub Action collects headlines from public RSS feeds and republishes the site on GitHub Pages.

## Turn it on (one time)
1. Push this repository to GitHub.
2. Go to **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
3. Go to **Actions → Print the edition → Run workflow**. Your site appears at `https://<your-username>.github.io/<repo-name>/`.

## Change the news sources
Edit `scripts/feeds.json`. Each category holds a list of feeds. Add `"keywords": [...]` to a feed to keep only matching stories.
The Action log shows `OK` or `FAIL` for every feed.

## Run it on your computer
```
python3 scripts/fetch_news.py
python3 -m http.server 8000      # then open http://localhost:8000
```

Note: GitHub pauses scheduled workflows after 60 days without repository activity; re-enable them from the Actions tab.
