# Publish EU Stranger free on Cloudflare Pages

Your free address will look like `https://eu-stranger.pages.dev` if that name is available.

## Before you begin
You need:
- A GitHub account with the `eu-stranger` repository containing this project.
- A Cloudflare account.
- Your Supabase project URL and public anon/publishable key.

## 1. Connect GitHub to Cloudflare Pages
1. Sign in at https://dash.cloudflare.com/
2. Open **Workers & Pages**.
3. Choose **Create application** → **Pages** → **Connect to Git**.
4. Authorize GitHub and select your `eu-stranger` repository.
5. Configure the build:
   - Framework preset: **Vite**
   - Production branch: `main`
   - Build command: `npm run build`
   - Build output directory: `dist`
6. In **Environment variables**, add:
   - `VITE_SUPABASE_URL` = your Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase anon/publishable key
7. Click **Save and Deploy**.

## 2. Choose your free address
After the first successful deployment:
1. Open the Pages project.
2. Go to **Custom domains**.
3. Use the assigned `*.pages.dev` address. You do not need to buy a domain.
4. If `eu-stranger.pages.dev` is already taken, choose another available name such as `eu-stranger-eu.pages.dev`.

## 3. Supabase configuration
Use the steps in `README.md` to create your Supabase project, run `supabase/schema.sql`, and enable Anonymous Sign-Ins.

## 4. Updating the site
Push changes to the `main` branch on GitHub. Cloudflare Pages automatically rebuilds and publishes the site.

## Important
I cannot create or claim a Cloudflare account or reserve a `pages.dev` subdomain on your behalf from this chat. The final subdomain is only assigned when you create the Pages project and Cloudflare confirms availability.
