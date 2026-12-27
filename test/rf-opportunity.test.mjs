import test from "node:test";
import assert from "node:assert/strict";
import { opportunity } from "../src/lib/forecast/opportunity.mjs";
const fields=[40000,17000,85,.57,2,100,86];
const lock=1700000000000;
const check=(mins,x=fields)=>opportunity(x,lock+mins*60000,lock,lock+mins*60000);
test("RF timing, missing inputs and probabilities",()=>{
 assert.equal(check(29).window,"early");
 assert.equal(check(30).window,"later");
 assert.equal(check(76).status,"outside_window");
 assert.equal(check(-1).status,"outside_window");
 assert.equal(opportunity(fields,lock,lock,lock-1).status,"outside_window");
 assert.equal(opportunity(fields,lock,lock,lock+900001).status,"outside_window");
 assert.equal(check(2,[40000,null,...fields.slice(2)]).status,"incomplete");
 for(const t of [1,35]){
 const p=check(t);
 assert.ok(p.five<=p.triple);
 for(const k of ["first","crash","triple","five"])assert.ok(p[k]>=0&&p[k]<=1);
 }
});