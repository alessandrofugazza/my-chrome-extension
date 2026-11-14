# my-chrome-extension

## Reading locations

Sign in on the extension's options page. On a normal web page, select text in
the main page and choose **Save reading location** from the right-click menu.
Open the extension popup on the same URL to return to or delete the saved
location. Each user has one location per exact URL; saving again replaces it.
Locations sync through Supabase and are private to the signed-in user. Chrome
notifications report whether saving succeeded.

The URL must match exactly, including its query and fragment. Selections in
inputs, editable fields, shadow roots, embedded frames, and Chrome's internal
pages are not supported. If the page changes, a saved passage may no longer be
found. Reload the extension after building and accept any new permissions.
Chrome may block extensions on some pages, such as the Chrome Web Store.

### Supabase setup

For a new installation, run the following in the Supabase SQL editor before
using reading locations. If you already created the table, use the upgrade
instructions below instead.

```sql
create table if not exists public.reading_locations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  url text not null,
  quote text not null,
  prefix text not null default '',
  suffix text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists reading_locations_user_url_key
  on public.reading_locations (user_id, url);

alter table public.reading_locations enable row level security;

grant select, insert, update, delete on public.reading_locations to authenticated;

create policy "Users can read their own reading locations"
  on public.reading_locations for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own reading locations"
  on public.reading_locations for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own reading locations"
  on public.reading_locations for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users can delete their own reading locations"
  on public.reading_locations for delete to authenticated
  using ((select auth.uid()) = user_id);
```

Run the policy statements once; they will report an error if those policies
already exist. The existing `pages` and `page_notes` tables are unchanged.

### Upgrade an existing reading locations table

This removes older duplicates, keeping the newest location for each user and
URL. Run it in the Supabase SQL editor before using the updated extension:

```sql
begin;

lock table public.reading_locations in access exclusive mode;

delete from public.reading_locations
where id in (
  select id from (
    select id, row_number() over (
      partition by user_id, url order by created_at desc, id desc
    ) as position
    from public.reading_locations
  ) ranked
  where position > 1
);

create unique index if not exists reading_locations_user_url_key
  on public.reading_locations (user_id, url);

grant update on public.reading_locations to authenticated;

drop policy if exists "Users can update their own reading locations"
  on public.reading_locations;
create policy "Users can update their own reading locations"
  on public.reading_locations for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

commit;
```
