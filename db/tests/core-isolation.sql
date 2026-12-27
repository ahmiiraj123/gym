-- Run only on an isolated QA branch. Synthetic rows are rolled back.
DO $$
DECLARE a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); ba uuid:=gen_random_uuid(); bb uuid:=gen_random_uuid(); m uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); blocked boolean:=false;
BEGIN
 BEGIN
 INSERT INTO gym.workspaces(id,name) VALUES(a,'Synthetic A'),(b,'Synthetic B');
 INSERT INTO gym.branches(workspace_id,id,name) VALUES(a,ba,'A branch'),(b,bb,'B branch');
 INSERT INTO gym.members(workspace_id,id,branch_id,display_name,member_number) VALUES(a,m,ba,'Fictional Member','QA-1');
 INSERT INTO gym.plans(workspace_id,id,name,price_minor,term_days) VALUES(b,p,'Plan B',4000,30);
 BEGIN
   INSERT INTO gym.memberships(workspace_id,member_id,plan_id,starts_on,ends_on,agreed_price_minor) VALUES(a,m,p,current_date,current_date+30,4000);
 EXCEPTION WHEN foreign_key_violation THEN blocked:=true;
 END;
 IF NOT blocked THEN RAISE EXCEPTION 'cross-tenant membership accepted'; END IF;
 blocked:=false;
 BEGIN
  INSERT INTO gym.checkins(workspace_id,member_id,branch_id) VALUES(a,m,bb);
 EXCEPTION WHEN foreign_key_violation THEN blocked:=true;
 END;
 IF NOT blocked THEN RAISE EXCEPTION 'cross-tenant check-in accepted'; END IF;
 INSERT INTO gym.checkins(workspace_id,member_id,branch_id) VALUES(a,m,ba);
 blocked:=false;
 BEGIN
  INSERT INTO gym.checkins(workspace_id,member_id,branch_id) VALUES(a,m,ba);
 EXCEPTION WHEN unique_violation THEN blocked:=true;
 END;
 IF NOT blocked THEN RAISE EXCEPTION 'duplicate open visit accepted'; END IF;
 RAISE EXCEPTION USING ERRCODE='P7777',MESSAGE='rollback synthetic rows';
 EXCEPTION WHEN SQLSTATE 'P7777' THEN NULL;
 END;
END $$;
