-- ============================================================
-- レシート家計簿：夫婦共有用のデータベース設定
-- Supabase の SQL Editor に全部貼り付けて「Run」してください。
-- ============================================================

-- 家計簿（世帯）。このアプリでは 1 つだけ作れる
create table public.households (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  invite_code text not null unique default upper(substr(md5(random()::text), 1, 8)),
  created_at timestamptz not null default now()
);

-- 家計簿のメンバー（1 人 1 つの家計簿）
create table public.members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  household_id uuid not null references public.households (id) on delete cascade,
  display_name text not null,
  created_at timestamptz not null default now()
);

-- レシート。中身は data（JSON）にまとめて保存する
create table public.receipts (
  id text primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  date text,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index receipts_household_date on public.receipts (household_id, date);

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger receipts_touch before update on public.receipts
for each row execute function public.touch_updated_at();

-- ログイン中の人の家計簿 ID
create function public.my_household() returns uuid
language sql stable security definer set search_path = '' as $$
  select household_id from public.members where user_id = auth.uid()
$$;

-- ---------- アクセス制限（同じ家計簿のメンバーだけ） ----------
alter table public.households enable row level security;
alter table public.members enable row level security;
alter table public.receipts enable row level security;

create policy "メンバーは自分の家計簿を見られる" on public.households
  for select to authenticated using (id = public.my_household());

create policy "メンバー一覧は同じ家計簿の人だけ" on public.members
  for select to authenticated using (household_id = public.my_household());
create policy "自分の表示名だけ変更できる" on public.members
  for update to authenticated using (user_id = auth.uid())
  with check (user_id = auth.uid() and household_id = public.my_household());

create policy "レシートは同じ家計簿の人だけ" on public.receipts
  for all to authenticated
  using (household_id = public.my_household())
  with check (household_id = public.my_household());

revoke all on public.households, public.members, public.receipts from anon;
grant select on public.households to authenticated;
grant select, update (display_name) on public.members to authenticated;
grant select, insert, update, delete on public.receipts to authenticated;

-- ---------- 家計簿を作る / 招待コードで参加する ----------
create function public.create_household(p_name text, p_display_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'ログインが必要です'; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'すでに家計簿に参加しています';
  end if;
  if exists (select 1 from public.households) then
    raise exception '家計簿はすでに作られています。招待コードで参加してください';
  end if;
  insert into public.households (name) values (coalesce(nullif(trim(p_name), ''), 'わが家')) returning id into hid;
  insert into public.members (user_id, household_id, display_name)
    values (auth.uid(), hid, coalesce(nullif(trim(p_display_name), ''), 'わたし'));
  return hid;
end $$;

create function public.join_household(p_code text, p_display_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'ログインが必要です'; end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    raise exception 'すでに家計簿に参加しています';
  end if;
  select id into hid from public.households where invite_code = upper(trim(p_code));
  if hid is null then raise exception '招待コードが正しくありません'; end if;
  if (select count(*) from public.members where household_id = hid) >= 4 then
    raise exception 'この家計簿のメンバーは上限に達しています';
  end if;
  insert into public.members (user_id, household_id, display_name)
    values (auth.uid(), hid, coalesce(nullif(trim(p_display_name), ''), 'わたし'));
  return hid;
end $$;

revoke execute on function public.create_household(text, text), public.join_household(text, text), public.my_household() from public, anon;
grant execute on function public.create_household(text, text), public.join_household(text, text), public.my_household() to authenticated;

-- ---------- レシート画像の保存場所（非公開） ----------
insert into storage.buckets (id, name, public) values ('receipts', 'receipts', false)
on conflict (id) do nothing;

create policy "画像は同じ家計簿の人だけ見られる" on storage.objects
  for select to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = public.my_household()::text);
create policy "画像は同じ家計簿の人だけ追加できる" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = public.my_household()::text);
create policy "画像は同じ家計簿の人だけ更新できる" on storage.objects
  for update to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = public.my_household()::text);
create policy "画像は同じ家計簿の人だけ削除できる" on storage.objects
  for delete to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = public.my_household()::text);

-- ---------- 相手の登録をすぐ画面に反映する ----------
alter publication supabase_realtime add table public.receipts;
