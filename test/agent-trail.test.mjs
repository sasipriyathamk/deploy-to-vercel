import test from "node:test";
import assert from "node:assert/strict";
import { lockTrail } from "../src/app/agent/trail.mjs";

const lock = {mint:"one",id:"42"};
const wait = {mint:"one",kind:"Wait",at:1,facts:{lockId:42}};
const entry = {...wait,kind:"Open",at:2};
const exit = {mint:"one",kind:"Exit",openedAt:2,at:3};
test("orders matching checks and joins only the exit for this entry",()=>{
  const events=[{...exit,mint:"two"},{...exit,openedAt:1},{...exit,at:1},exit,entry,
    {...wait,facts:{lockId:43}},wait];
  assert.deepEqual(lockTrail(events,lock),{checks:[wait,entry],exit});
});
test("partial journal cannot infer closure from another lock or an orphan exit",()=>{
  assert.equal(lockTrail([exit,wait],lock).exit,null);
  assert.equal(lockTrail([entry,exit],{...lock,id:"43"}).exit,null);
});
