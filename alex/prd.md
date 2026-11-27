# Crawley Today: PRD v1.0

## Problem Statement
What is actually happening in Crawley is spread across Reddit threads, council notices, local news sites and hundreds of small business websites and social accounts. Nobody has time to check them all, and local papers cover a thin slice of it. Crawley Today is a public web app where an AI editor and its sub-agents do that checking every night and publish a short, fact-checked edition of local stories by 7am.

## Users
- Primary: residents of Crawley borough (about 120,000 people) who want to know what is going on locally without trawling feeds. Skews to commuters and families checking their phone in the morning.
- Persona 1, "the commuter": checks the site on the train to Gatwick or London. Wants a two-minute scan of what's new.
- Persona 2, "the local regular": cares about new openings, closures, events and roadworks in their neighbourhood. Shares stories in their own WhatsApp groups.
- Internal users: the sigmoid squirrels, the owners. They do not edit stories but they will check the private run log to spot a bad edition and can unpublish a story.

## Jobs To Be Done
1. When I wake up, I want to see what's new in Crawley today, so I can stay informed without checking ten sources.
2. When a business opens, closes, changes or runs something new, I want to hear about it, so I can try it or know what's changing on my high street.
3. When something is happening locally (events, council decisions, roadworks, community news), I want a short, accurate summary, so I can act on it or talk about it.
4. (Owner) When the nightly run finishes, I want to see what the editor found, rejected and published, and why, so I can trust an autonomous system and catch problems fast.

## Out of Scope
- Facebook groups and Nextdoor (no public API; scraping breaks their terms). Business Facebook and Instagram *pages* are in scope via Apify.
- Human approval or editing of stories before publishing.
- Reader accounts, logins, saved stories, preferences.
- Email newsletter, push notifications.
- Comments, reactions, reader tip submissions (v2).
- Separate section pages (stories are tagged, shown in one feed).
- Ads, sponsorship, paywall or any monetisation.
- Any area outside Crawley borough.
- Stories that name individuals in crime, court cases, allegations or rumours (hard banned, see below).
- Video, audio, galleries. One image per story only.
- Real photos from sources. All images are AI-generated.

## User Flows

### Flow 1: reader reads today's edition
1. Reader lands on the homepage.
2. They see today's date and the stories published in this morning's edition, newest edition first, each as a card: image, category tag, headline.
3. Below today's edition, earlier stories continue in reverse date order (paginated).
4. Reader taps a card and opens the article page: image, headline, category tag, publish date, body copy, and a short list of source links at the bottom.
5. Reader can share the article URL; it renders a proper link preview (image and headline).
6. On a quiet day where nothing cleared the bar, the homepage shows "No new stories today" above the previous editions.

### Flow 2: nightly edition (the editor agent, no human involved)
1. 3am: a scheduled job starts a run and creates a Run record.
2. The editor agent spawns research sub-agents, one per source type:
   - Reddit (r/crawley and related posts mentioning Crawley).
   - Local news sites and RSS feeds.
   - Official sources (Crawley Borough Council news and planning, West Sussex County Council, Sussex Police news, roadworks).
   - Events listings.
   - Business websites (change detection against the last snapshot).
   - Business Instagram and Facebook pages (new posts since last run, via Apify).
3. Each researcher returns findings: source, URL, captured text, timestamp.
4. The editor groups findings into candidate stories and drops anything already published in the last 30 days, unless there is a genuinely new development.
5. Fact-check sub-agent checks every candidate: it needs two independent sources, or one authoritative source (council, police, the business's own website or account). Fails are rejected with a reason.
6. Legal screen: any candidate that names an individual in connection with crime, court, allegations or rumour is rejected outright.
7. The editor scores the survivors for local interest and keeps whatever clears the bar. There is no fixed number; it may be zero or fifteen.
8. Writer sub-agents draft each story: headline, body, category tag, source list.
9. Copy review sub-agent checks each draft against the copy guidelines and either passes it, sends it back once for rewrite, or rejects it.
10. An image is generated for each passed story (illustrative, no real identifiable people, no real logos or brand marks).
11. The editor publishes the passed stories as today's edition. Target: live by 7am.
12. The Run record is closed with status, counts, cost and any errors.
13. If a run fails, nothing half-finished is published; the run log shows the failure.

### Flow 3: owner checks the run log
1. Alex goes to the private run log URL and logs in with the single owner password.
2. He sees a list of runs: date, status, sources checked, findings, candidates, published, rejected, cost, duration.
3. He opens a run and sees every candidate story with its decision and reason (failed fact-check, banned topic, duplicate, below the bar, failed copy review, published).
4. On any published story he can click Unpublish. It disappears from the public site immediately.

### Flow 4: business list setup (owner, occasional)
1. A seeding job pulls businesses in Crawley borough from Google Places (name, category, address, website, place ID).
2. Social handles are found from each business's website where listed.
3. The list is refreshed monthly to catch new openings and closures.

## Data Model
- **Source**: a place the researchers check. Type (reddit, news, official, events, business_website, business_social), name, URL, active flag.
- **Business**: name, Google place ID, category, address, neighbourhood, website URL, Instagram handle, Facebook page URL, active flag. Has many Snapshots.
- **Snapshot**: the last captured state of a business website or social feed, used to detect what's new. Belongs to Business. Content hash, captured text, captured at.
- **Run**: one nightly edition attempt. Started at, finished at, status (running, succeeded, failed), counts, cost, error log. Has many Findings and Candidates.
- **Finding**: a raw item a researcher returned. Belongs to Run and Source. URL, captured text, captured at.
- **Candidate**: a possible story. Belongs to Run, links to many Findings. Summary, fact-check result, interest score, decision (published, rejected), rejection reason. Has at most one Article.
- **Article**: a published story. Headline, slug, body, category tag, image, source links, published at, status (published, unpublished). Belongs to Candidate.
- **Copy guidelines**: a single versioned markdown document the copy reviewer and writers follow. Includes the banned topics list. Lives in the codebase in v1.

Category tags (fixed list in v1): News, What's On, Food and Drink, Openings and Closures, Council, Travel, Community.

## Integrations
- **LLM provider (Claude)**: runs the editor and all sub-agents. Data out: findings and drafts. Data in: decisions, scores and copy.
- **Reddit API**: read-only search of r/crawley and Crawley mentions. Data in: posts and comments.
- **News and official sites**: RSS where available, otherwise scraped pages. Data in: headlines, article text, notices.
- **Web scraping service**: fetches business websites and official pages as clean text for change detection.
- **Apify**: public Instagram and Facebook business page posts. Data in: new posts since last run.
- **Google Places API**: seeds and refreshes the business list. Data in: name, category, address, website, place ID.
- **Image generation API**: one illustrative image per article. Data out: prompt. Data in: image file.
- **Privacy-friendly analytics**: page views and returning visitors only, no cookies, so no consent banner is needed.

## Auth & Permissions
- Public: anyone can read the homepage and articles. No accounts.
- Owner: one password-protected area containing the run log and the Unpublish action. Single owner credential, no user management.

## Success Criteria
1. Reliability: an edition (or an explicit "no new stories" day) is live by 7am on at least 95% of days.
2. Accuracy: fewer than 1 correction or unpublish per 30 published stories.
3. Safety: zero published stories breaching the banned topics list.
4. Freshness: at least 70% of published stories come from sources other than local news sites (Reddit, official notices, businesses), proving the "not just what's online elsewhere" angle.
5. Audience: 500 weekly returning readers within 3 months of launch.

## MVP Definition
In:
- Public homepage feed and article pages (image, headline, category tag, date, body, source links).
- Nightly autonomous run at 3am: research, fact-check, legal screen, select, write, copy review, image, publish.
- Sources: Reddit, local news, official sources, events listings, business websites, business Instagram and Facebook pages via Apify.
- Business list seeded from Google Places for Crawley borough.
- Copy guidelines file with hard banned topics.
- Private run log with Unpublish.
- Basic privacy-friendly analytics.
- Mobile-first layout.

Deferred:
- Section pages, reader tips, email digest, accounts, monetisation, Facebook groups, Nextdoor, owner editing tools.

## Future Considerations
1. Section pages per category tag, Time Out style.
2. Reader tip form feeding the next night's research.
3. Morning email edition.
4. Local sponsor slot per edition.
5. Template the whole system so it can be cloned for other towns.
