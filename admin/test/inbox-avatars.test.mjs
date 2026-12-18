import { test } from "node:test";
import assert from "node:assert/strict";
import api from "../netlify/functions/api.mjs";
import { createAvatarLookup, safeAvatarUrl } from "../netlify/lib/inbox-avatars.mjs";
const picture = "https://scontent.example.fbcdn.net/avatar.jpg";
test("accepts only clean HTTPS Meta CDN avatar URLs", () => {
  assert.equal(safeAvatarUrl(picture), picture);
  for (const url of ["http://a.fbcdn.net/a", "https://fbcdn.net.evil.test/a", "https://facebook.com/a", "https://a.fbcdn.net/a?access_Token=test", "https://user@a.fbcdn.net/a"]) {
    assert.equal(safeAvatarUrl(url), null, url);
  }
});
test("coalesces profile lookups and negative-caches permission failures", async () => {
  let fetched = 0;
  const lookup = createAvatarLookup(async (id) => {
    fetched++;
    if (id === "97") throw Error("not available");
    return { profile_pic: picture };
  });
  assert.deepEqual(await Promise.all([lookup("7","5"),lookup("7","5")]),[picture,picture]);
  assert.equal(await lookup("7","97"),null);
  assert.equal(await lookup("7","97"),null);
  assert.equal(fetched,2);
});
test("profile route requires owner and resolves only a thread on the configured Page", async () => {
  Object.assign(process.env,{SUPABASE_URL:"https://database.test",SUPABASE_ANON_KEY:"test",OKRB_OWNER_USER_ID:"owner",OKRB_PAGE_ID:"10",OKRB_PAGE_TOKEN:"secret-fixture"});
  const previous = globalThis.fetch, calls=[];
  let lead = false;
  globalThis.fetch = async (input, options={}) => {
    const url = new URL(input), json=(d)=>new Response(JSON.stringify(d));
    calls.push([url,options.method || "GET"]);
    if (url.pathname==="/auth/v1/user") return json({id:"owner"});
    if (url.pathname==="/rest/v1/fb_leads") {
      assert.equal(url.searchParams.get("thread_id"),"eq.t_9");
      assert.equal(url.searchParams.get("page_id"),"eq.10");
      assert.equal(url.searchParams.get("user_id"),"eq.owner");
      return json(lead ? [{psid:"818"}]:[]);
    }
    assert.equal(url.hostname,"graph.facebook.com");
    assert.match(url.pathname,/\/818$/);
    assert.equal(url.searchParams.get("fields"),"profile_pic");
    return json({profile_pic:picture});
  };
  try {
    const address = "https://admin.test/api/avatar?id=t_9";
    assert.equal((await api(new Request(address))).status,401);
    assert.equal(calls.length,0);
    const req=()=>new Request(address,{headers:{cookie:"__Host-okrb_at=owner-token"}});
    assert.deepEqual(await (await api(req())).json(),{url:null});
    assert(!calls.some(([url])=>url.hostname==="graph.facebook.com"));
    lead=true;
    assert.deepEqual(await (await api(req())).json(),{url:picture});
    assert(calls.every(([,method])=>method==="GET"));
  } finally { globalThis.fetch = previous; }
});
