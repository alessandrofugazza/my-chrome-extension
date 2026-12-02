# my-chrome-extension

## Chrome window snapshots (Windows)

The options page can save or restore one local snapshot for the current Chrome
profile. It saves normal windows' Chrome **Name window** names, window state and
position, tab URLs and order, active and pinned tabs, and tab group names, colors
and collapsed state. Incognito windows are never saved. The snapshot is a
plaintext JSON file containing URLs, not a cloud backup.

Setup:

1. Build with `npm run build`, load or reload the `dist` extension in
   `chrome://extensions`, and accept the additional permissions.
2. Copy the extension ID from `chrome://extensions` and run, using your chosen
   Windows Python interpreter:

   ```powershell
   python .\chrome-window-host\register.py YOUR_EXTENSION_ID
   ```

   The helper uses only Python's standard library and Windows PowerShell UI
   Automation. Registration writes a Chrome native-messaging entry under
   `HKEY_CURRENT_USER`. If you move the helper folder, change Python
   environments, or change the extension ID, run registration again.
3. Use **Save windows** or **Restore windows** on the options page. Saving
   replaces `chrome-window-host\windows.json`; restoring opens additional windows
   and does not close existing ones. You do not need to sign in.
   If saved window bounds are incompatible with the current screen layout,
   Chrome chooses a default position and size for those windows.

Chrome's window-name controls must currently be in English. During save and
restore the helper briefly focuses windows and opens Chrome's naming dialog;
close other dialogs and avoid changing the windows until the operation finishes.
Windows are named before saved pages are opened to reduce interference from
page prompts. If a name cannot be set, restoration continues and reports which
windows need to be named manually.
If a window or tab cannot be restored, the error reports that restoration
stopped; windows already opened are left in place. Chrome may restrict some
special URLs. This is not a full browser session backup: form contents, tab
history, shared-group membership and other in-page state are not preserved.
The helper folder is standalone, but moving it requires registering it again.

## Page notes

Use the popup to add, edit, or delete notes and to mark the current page as
read or unread. The options page can also delete individual notes or all notes
for a page. Chrome notifications and in-page messages report the outcome.
Notifications use a green check for success and a red cross for failure.
The toolbar badge shows `DONE` for read pages, or `NOTE` for unread pages with
notes. Read status takes priority when a page has both.

Run this in the Supabase SQL editor before using completion dates. It converts
existing timestamps to calendar dates in the Europe/Rome time zone:

```sql
alter table public.pages add column if not exists completed_at date;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'pages'
      and column_name = 'completed_at' and data_type = 'timestamp with time zone'
  ) then
    alter table public.pages
      alter column completed_at type date
      using (completed_at at time zone 'Europe/Rome')::date;
  end if;
end;
$$;
```

The popup and notification show the completion date. New dates use the device's
local calendar day, regardless of its time zone.
Opening or reloading a completed page also shows a notification. Marking it
unread clears the date; marking it read again records a new date. Pages
marked read before this column was added have an unknown completion date.

Editing uses the existing `page_notes` table. No schema change is needed if
authenticated users already have update permission and a row-level security
policy allowing them to update their own notes. Otherwise, an administrator
can run the following in the Supabase SQL editor:

```sql
grant update on public.page_notes to authenticated;

drop policy if exists "Users can update their own page notes" on public.page_notes;
create policy "Users can update their own page notes"
  on public.page_notes for update to authenticated
  using (exists (
    select 1 from public.pages
    where pages.id = page_notes.page_id and pages.user_id = (select auth.uid())
  ))
  with check (exists (
    select 1 from public.pages
    where pages.id = page_notes.page_id and pages.user_id = (select auth.uid())
  ));
```

This assumes the existing `pages.user_id` identifies the owner and that row
level security is enabled. Existing `SELECT` policies must also allow users to
see their own pages and notes.

## Reading locations

Sign in on the extension's options page. On a normal web page, select text in
the page or an embedded frame and choose **Save reading location** from the right-click menu.
Open the extension popup on the same URL to return to or delete the saved
location using the red trash icon. Each user has one location per exact URL;
saving again replaces it.
Locations sync through Supabase and are private to the signed-in user. Chrome
notifications report whether saving succeeded. **Go to text** highlights the
saved passage until the page reloads. If a selection longer than 200 characters
changes after its first 200 characters, the extension can still return to and
highlight that beginning when it is unique on the page.

The URL must match exactly, including its query and fragment. Selections in
inputs, editable fields, shadow roots, and Chrome's internal pages are not
supported. For embedded frames, if the frame URL changes, the extension searches
related frames for a unique match. If the page changes, a saved
passage may no longer be found. Reload the extension after building, accept
the webNavigation permission, and reload open pages. Chrome may block extensions
on some pages or frames, such as the Chrome Web Store.
The full embedded frame URL is stored in Supabase, including any query string
or fragment.

To add embedded-frame support to an existing installation, run this in the
Supabase SQL editor:

```sql
alter table public.reading_locations add column if not exists frame_url text;
```

Existing locations remain associated with the main page.

### Supabase setup

For a new installation, run the following in the Supabase SQL editor before
using reading locations. If you already created the table, use the upgrade
instructions below instead.

```sql
create table if not exists public.reading_locations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  url text not null,
  frame_url text,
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
already exist. The reading locations setup does not change `pages` or `page_notes`.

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
