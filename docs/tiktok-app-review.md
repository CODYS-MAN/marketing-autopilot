# TikTok app review: submission text

These texts are accurate, and say the tool is used for Flashblock's own account. TikTok's guidelines
(checked 2026-12-22) exclude private-use apps and tools for posting to accounts you or your team
manage, so a rejection is likely. Public posting also needs a separate Content Posting API audit.

## App details: Description (max 120 characters)
```text
Plans, reviews and publishes a brand's TikTok photo and video posts. A person approves each post before it goes out.
```

## App review: how each product and scope works (max 1,000 characters)
```text
Marketing Autopilot is a web tool Flashblock built and uses to manage its own brand's TikTok posts.
Login Kit, user.info.basic, user.info.profile: on Accounts we click Connect TikTok and authorize. The account's display name and username show which account is connected.
Content Posting API, video.publish (Direct Post): in Review, each post has a Post to TikTok panel with the creator's nickname and avatar, a preview, who can see it (no default), comment/duet/stitch (off by default), commercial content disclosure and the Music Usage consent. Nothing is sent until a person approves it. It then posts at its scheduled time, and we say it may take a few minutes to appear.
video.upload: included with the Content Posting API. We do not use draft uploads.
user.info.stats: follower count on the Stats page.
video.list: views, likes, comments and shares of the posts we published, on the Stats page.
Disconnecting an account revokes access and deletes its tokens.
```

## Privacy policy: section on flashblock.app (published 2026-12-22)
```text
## Marketing Autopilot and TikTok

Marketing Autopilot is a separate web tool (flashblock-autopilot.netlify.app) that we use to plan and publish social media posts. It is not part of the Flashblock app and does not use data from the app's users.

When a TikTok account is connected to it, with the account holder's permission, we receive and store the account's ID, username and display name, its follower count, and the views, likes, comments and shares of posts published through the tool. We also store the access tokens TikTok issues, in encrypted form. We use this information only to publish posts that a person has approved and to show their results. We do not sell it or use it for advertising.

Access can be withdrawn at any time by disconnecting the account in Marketing Autopilot, which deletes the stored tokens, or in TikTok's own settings. To have the remaining account information and statistics deleted, email flashblockapp@gmail.com.
```

## Terms: section on flashblock.app (published 2026-12-22)
```text
## Marketing Autopilot

Marketing Autopilot (flashblock-autopilot.netlify.app) is a web tool for planning and publishing social media posts, available only to people we have given access. Anyone who connects a TikTok account to it must have the right to use that account, and remains responsible for the posts they approve and for following TikTok's Terms of Service, Community Guidelines and Music Usage Confirmation. Posts are sent to TikTok only after approval, and TikTok may refuse, limit or remove them.
```

## Demo video (record in the Sandbox, address bar visible)
1. flashblock-autopilot.netlify.app → Accounts → Connect TikTok → sign in and authorize (scopes visible).
2. The TikTok account appears on Accounts with its name.
3. Review queue → a TikTok post → the Post to TikTok panel: nickname, who can see it, checkboxes, commercial content on/off, consent line → Approve.
4. TikTok app: the post on the profile.
5. Stats page: TikTok numbers (a second clip later if stats are not in yet).
