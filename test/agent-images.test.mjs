import test from "node:test";
import assert from "node:assert/strict";
import {imageMap, cash} from "../src/app/agent/metadata.mjs";

test("display images are keyed by mint and limited to secure metadata hosts",()=>{
  const good="https://static.datapi.jup.ag/logo.png";
  const urls=[good,null,"bad","https://cdn.dexscreener.com.example.org/logo","http://ipfs.io/x","https://a@ipfs.io/x"];
  assert.deepEqual(imageMap(urls.map((image_url,mint)=>({mint,image_url}))),{0:good});
});
test("exit dollars match portfolio signs and preserve missing values",()=>{
  assert.deepEqual([-5.45,25.57,0,null].map(cash),["−$5.45","+$25.57","$0.00","—"]);
});
test("DexScreener thumbnails use supported 64px dimensions",()=>{
  const image_url="https://cdn.dexscreener.com/cms/images/logo?width=800&height=800&format=auto";
  assert.equal(imageMap([{mint:"one",image_url}]).one,image_url.replaceAll("800","64"));
});
