-- Rollback-only integration checks against the installed RPC. No Meta calls, no committed rows.
begin;
select set_config('request.jwt.claim.sub','1132d110-220b-46e8-98a4-fcc78268c71a',true);
do $$
declare src record; draft jsonb; claimed jsonb; other jsonb; lesson1 jsonb; lesson2 jsonb; tok uuid; failed boolean;
begin
  if has_function_privilege('anon','public.okrb_review_action(text,text,bigint,integer,text,jsonb,text,uuid,text)','execute') then raise exception 'anon can execute'; end if;
  if has_table_privilege('authenticated','public.okrb_reply_reviews','update') then raise exception 'direct update allowed'; end if;
  select m.id,m.psid,l.thread_id into src from public.fb_lead_messages m join public.fb_leads l
    on l.psid=m.psid and l.page_id=m.page_id and l.user_id=m.user_id
    where m.user_id='1132d110-220b-46e8-98a4-fcc78268c71a' and m.page_id='100539118691981' and l.thread_id is not null limit 1;
  if not found then raise exception 'No existing source for rollback fixture'; end if;
  insert into public.okrb_reply_reviews(id,psid,thread_id,original_text,text,created_at)
    values(src.id,src.psid,src.thread_id,'Original','Original',now()+interval '1 hour')
    on conflict(id) do update set status='pending',version=1,created_at=now()+interval '1 hour';
  draft:=public.okrb_review_action(src.psid,'approve',src.id,1);
  if draft->>'status'<>'queued' then raise exception 'approve did not queue'; end if;
  failed:=false;
  begin perform public.okrb_review_action(src.psid,'edit',src.id,1,'stale edit'); exception when others then failed:=true; end;
  if not failed then raise exception 'stale edit accepted'; end if;
  draft:=public.okrb_review_action(src.psid,'pause',src.id,(draft->>'version')::int);
  if draft->>'status'<>'pending' then raise exception 'pencil did not pause'; end if;
  draft:=public.okrb_review_action(src.psid,'edit',src.id,(draft->>'version')::int,'One-off wording');
  if draft->>'text'<>'One-off wording' or draft->>'original_text'<>'Original' then raise exception 'edit lost history'; end if;
  if exists(select 1 from public.okrb_reply_coaching where review_id=src.id) then raise exception 'pencil taught a rule'; end if;
  lesson1:=public.okrb_review_action(src.psid,'coach',src.id,null,'Older rule','{"proposal":"Original","messages":[]}'::jsonb,'general');
  lesson2:=public.okrb_review_action(src.psid,'coach',src.id,null,'Newer rule','{"proposal":"Original","messages":[]}'::jsonb,'general');
  if (lesson2->>'id')::bigint <= (lesson1->>'id')::bigint then raise exception 'coaching order not stable'; end if;
  -- Remove other pre-existing test candidates from this transaction's queue.
  update public.okrb_reply_reviews set status='declined' where psid=src.psid and id<>src.id and status='queued';
  draft:=public.okrb_review_action(src.psid,'approve',src.id,(draft->>'version')::int);
  if public.okrb_review_action(src.psid,'claim',src.id) <> 'null'::jsonb then raise exception 'sent before due'; end if;
  update public.okrb_reply_reviews set send_after=clock_timestamp()-interval '1 second' where id=src.id;
  claimed:=public.okrb_review_action(src.psid,'claim',src.id);
  if claimed->>'text'<>'One-off wording' then raise exception 'worker did not claim latest edit'; end if;
  other:=public.okrb_review_action(src.psid,'claim',src.id);
  if other <> 'null'::jsonb then raise exception 'duplicate worker claimed'; end if;
  failed:=false;
  begin perform public.okrb_review_action(src.psid,'manual_claim'); exception when others then failed:=true; end;
  if not failed then raise exception 'manual reply raced a send'; end if;
  perform public.okrb_review_action(src.psid,'finish',src.id,null,'Sent',null,'sent',(claimed->>'token')::uuid,'test-message');
  update public.okrb_reply_reviews set status='queued' where id=src.id;
  tok:=(public.okrb_review_action(src.psid,'manual_claim')->>'token')::uuid;
  perform public.okrb_review_action(src.psid,'manual_finish',null,null,null,null,'general',tok,null);
  if (select status from public.okrb_reply_reviews where id=src.id)<>'queued' then raise exception 'failed manual send declined proposal'; end if;
  tok:=(public.okrb_review_action(src.psid,'manual_claim')->>'token')::uuid;
  -- A future created_at was used above to isolate stale-thread checks; make it eligible for manual decline.
  update public.okrb_reply_reviews set created_at=now()-interval '1 minute' where id=src.id;
  perform public.okrb_review_action(src.psid,'manual_finish',null,null,null,null,'general',tok,'manual-test');
  if (select status from public.okrb_reply_reviews where id=src.id)<>'declined' then raise exception 'manual send did not decline'; end if;
  perform public.okrb_review_action(src.psid,'coach',src.id,null,'Coach after decline','{"messages":[]}'::jsonb,'answer');
  perform set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);
  failed:=false;
  begin perform public.okrb_review_action(src.psid,'list'); exception when insufficient_privilege then failed:=true; end;
  if not failed then raise exception 'non-owner allowed'; end if;
  raise notice 'PASS: owner gate, CAS, pause/edit, no implicit coaching, ordered coaching, delay, duplicate claim, manual/send exclusion, manual decline, coach after decline';
end $$;
rollback;
