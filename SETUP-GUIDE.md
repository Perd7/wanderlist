# Wanderlist setup guide

Four parts, about 20 minutes in total. Do them in order.

---

## Part 1: Set up the database (Supabase)

1. Open **supabase.com/dashboard** and click your **wanderlist** project.
2. In the left menu, click **SQL Editor**, then **New query**.
3. Open the file `supabase/setup.sql` from this folder (right-click, then **Open with → Notepad**).
   Select everything (Ctrl+A), copy (Ctrl+C), and paste it into the Supabase query box (Ctrl+V).
4. Click **Run**. You should see **"Success. No rows returned"**.

## Part 2: Lock the door and create your two logins

**Turn off public sign-ups** (so nobody else can make an account):

1. Left menu: **Authentication → Sign In / Providers** (on some screens it's under **Settings**).
2. Turn **off** "Allow new users to sign up". Click **Save**.

**Create the two logins:**

1. Left menu: **Authentication → Users**.
2. Click **Add user → Create new user**.
3. Type Jacques's email and a password. Tick **Auto Confirm User**. Click **Create user**.
4. Do the same for Esté.

Choose the passwords yourselves; nobody else needs to know them.

## Part 3: Put the app online (GitHub)

1. Go to **github.com** and sign in as **Perd7**.
2. Top right, click **+** then **New repository**.
   - Repository name: `wanderlist`
   - Choose **Public** (needed for free hosting; your lists and photos stay private in Supabase).
   - Click **Create repository**.
3. On the next page, click the link **"uploading an existing file"**.
4. Open the **Website** folder on your Desktop, select **everything inside it** (Ctrl+A),
   and drag it onto the GitHub page. Wait until all files are listed, then click **Commit changes**.
5. Click **Settings** (top of the repository) → **Pages** (left menu).
   Under **Branch**, choose **main** and **/ (root)**, then click **Save**.
6. Wait 1 to 2 minutes. Your app is now at:
   **https://perd7.github.io/wanderlist/**

**Start the keep-awake job once** (it then runs every 3 days on its own):

1. In the repository, click **Actions**.
2. Click **Keep Wanderlist awake** on the left, then **Run workflow → Run workflow**.
3. After a minute it should show a green tick.

## Part 4: Put it on your iPhones

On each iPhone:

1. Open **Safari** (it must be Safari) and go to **https://perd7.github.io/wanderlist/**
2. Tap the **Share** button (square with an arrow), then **Add to Home Screen**, then **Add**.
3. Open **Wanderlist** from the home screen and sign in with your email and password.
4. Type your first name when asked.
5. When it offers **Face ID**, tap **Turn on Face ID**.

Always open it from the home-screen icon, not from Safari, so you stay signed in.

---

## Update 2: Google place search, menu finder and "What to look out for"

What this adds: when you add a place, search for it by name and the app fills in the address,
type, price, website, exact Google Maps link, a menu link (if it can find one), Google's star
rating, and "What to look out for": the dishes Google reviewers recommend most.

Do these in order.

**A. Add the new fields to the database**

1. Supabase → **SQL Editor** → **New query**.
2. Open `supabase/update-2-place-search.sql` in Notepad, copy everything, paste it in, click **Run**.
3. You should see "Success. No rows returned".

**B. Add the menu finder**

1. Supabase → left menu → **Edge Functions**.
2. Click **Deploy a new function** → **Via Editor**.
3. Name the function exactly: `find-menu`
4. Delete the sample code in the editor. Open `supabase/functions/find-menu/index.ts` in Notepad,
   copy everything, and paste it in.
5. Click **Deploy function**.
6. Open the function's **Settings** tab. Switch **"Verify JWT with legacy secret"** **off** and click
   **Save changes**. (The menu finder checks that you're signed in by itself; the old setting would
   block your sign-ins because this project uses Supabase's newer login keys.)

**C. Upload the new app files to GitHub**

1. Open your `wanderlist` repository on GitHub → **Add file** → **Upload files**.
2. Select everything inside the Website folder (Ctrl+A) and drag it onto the page.
   GitHub replaces the old files with the new ones.
3. Click **Commit changes**.

**D. Put a daily limit on Google (so it can never charge you)**

1. Google Cloud → ☰ → **APIs & Services** → **Enabled APIs & services** → **Places API (New)**.
2. Open the **Quotas** tab (it may be called **Quotas & System Limits**).
3. For each row that ends in **"per day"**, tick it → **Edit** → set a limit of **200** → **Submit**.
4. Optional: ☰ → **Billing** → **Budgets & alerts** → **Create budget** of **$1** to get an email
   if anything is ever charged.

---

## Good to know

- **"What to look out for"** is worked out from the 5 reviews Google shares with apps (only the
  4- and 5-star ones count). Tap **Refresh** on a place to check the latest reviews again. You can
  also edit the text yourself under **Edit**.
- **Places added before this update:** open the place → **Edit** → **Fill in from Google**.
- **Try it without signing in:** add `?demo` to the address
  (https://perd7.github.io/wanderlist/?demo). The demo uses sample data and saves nothing.
- **Changing the price symbol** (for example to R): open `js/config.js`, change `'$'` to `'R'`,
  and upload that file to GitHub again.
- **If Supabase ever emails you that the project is paused:** open the dashboard and click
  **Restore project**. Nothing is lost. (The keep-awake job should stop this from happening.)
