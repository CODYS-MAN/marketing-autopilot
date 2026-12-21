# TikTok app review: submission text

Paste into developers.tiktok.com → Flashblock app → Production → App review → "Explain how each product and scope works".

```text
Marketing Autopilot (flashblock-autopilot.netlify.app) is Flashblock's internal tool for publishing to our own TikTok account.
Login Kit + user.info.basic, user.info.profile: on the Accounts page we click Connect TikTok, sign in and authorize; we show the account's nickname and avatar so we know which account posts.
video.publish (Content Posting API, Direct Post): in the review queue each post has a Post to TikTok panel that shows the creator's nickname and lets us choose who can see it (no default), comments/duet/stitch, the commercial content disclosure, and the Music Usage consent. When we approve, we publish our photo carousel or video at the scheduled time and tell the user it may take a few minutes to appear.
user.info.stats, video.list: our Stats page shows follower count and views, likes, comments and shares of the posts we published.
Only our own team uses the tool, and a person approves every post.
```

## Demo video (record in the Sandbox, address bar visible)
1. flashblock-autopilot.netlify.app → Accounts → Connect TikTok → sign in and authorize (scopes visible).
2. The TikTok account appears on Accounts with its name.
3. Review queue → a TikTok post → the Post to TikTok panel: nickname, who can see it, checkboxes, commercial content on/off, consent line → Approve.
4. TikTok app: the post on the profile.
5. Stats page: TikTok numbers (a second clip later if stats are not in yet).
