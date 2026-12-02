-- Lets admins see every login (including ones created in the Supabase dashboard that have no role yet),
-- so they can assign Admin / Referee from the app without the secret key. Run once in SQL Editor.
create or replace function public.admin_list_users()
returns table(id uuid, email text, name text, role text, last_sign_in timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_admin() then raise exception 'Only admins can list users'; end if;
  return query
    select u.id, u.email::text, p.name, p.role, u.last_sign_in_at
    from auth.users u left join public.profiles p on p.id = u.id
    order by u.created_at;
end $$;

revoke all on function public.admin_list_users() from public, anon;
grant execute on function public.admin_list_users() to authenticated;
