import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkPlan, checkHosts } from "./free-plan.mjs";
import { monitor } from "../Backend/services/operations.js";

const now = Date.parse("2030-01-01T00:00:00Z");
const account = "123456789012";
const plan = {
  accountId:account, accountPlanType:"FREE", accountPlanStatus:"ACTIVE",
  accountPlanExpirationDate:"2030-01-03T00:00:00+00:00",
  accountPlanRemainingCredits:{unit:"USD",amount:10},
};

test("only the expected free account with confirmed credits and a day to spare passes",()=>{
  checkPlan(plan,account,now);
  for (const changes of [
    {accountId:"999999999999"}, {accountPlanType:"PAID"}, {accountPlanStatus:"EXPIRED"},
    {accountPlanStatus:undefined}, {accountPlanExpirationDate:"2030-01-02T00:00:00Z"},
    {accountPlanExpirationDate:"2029-12-31T00:00:00Z"}, {accountPlanExpirationDate:"unknown"},
    ...[undefined,{amount:10},{unit:"USD",amount:0},{unit:"USD",amount:"1"}]
      .map(accountPlanRemainingCredits=>({accountPlanRemainingCredits})),
  ]) assert.throws(()=>checkPlan({...plan,...changes},account,now));
});

test("both staging host types match the eligibility check and use standard CPU credits",()=>{
  const template = readFileSync(new URL("./staging.yml",import.meta.url),"utf8");
  assert.equal(template.match(/InstanceType: t3\.small\s+CreditSpecification: \{CpuCredits: standard\}/g)?.length,2);
});

test("one environment publishes at most ten metrics covering every dashboard and alarm",async()=>{
  const db = {prepare:()=>({get:()=>({pending:0,oldest:null,failed:0,calls:0})})};
  const metrics = monitor(db,{});
  const names = report => {
    const [group] = report._aws.CloudWatchMetrics;
    assert.deepEqual(group.Dimensions,[["Environment"]]);
    assert.equal(group.Namespace,"Bench");
    return group.Metrics.map(({Name})=>{
      assert(Number.isFinite(report[Name]));
      return Name;
    });
  };
  const idle = names(metrics.snapshot(true));
  const run = metrics.observe(async()=>({status:"ok"}));
  await run({language:"python"});
  await run({language:"javascript"});
  metrics.count("SyncConflicts");
  const active = metrics.snapshot(true);
  const published = new Set([...idle,...names(active)]);
  assert(published.size <= 10);
  assert.equal(active.SyncConflicts,1);
  assert(!published.has("SyncConflicts"));
  const template = readFileSync(new URL("./staging.yml",import.meta.url),"utf8");
  const dashboard = JSON.parse(template.split("DashboardBody: !Sub |")[1].split("Outputs:")[0]);
  const widgets = dashboard.widgets.flatMap(w=>w.properties.metrics.map(m=>m[1]));
  assert.deepEqual(new Set(widgets),published);
  const alarms = Array.from(template.matchAll(/MetricName: (\w+)/g),m=>m[1]);
  assert.equal(alarms.length,5);
  for (const name of alarms) assert(idle.includes(name),name);
});

test("the HTTP challenge is opt-in and HTTPS remains operator-only",()=>{
  const template = readFileSync(new URL("./staging.yml",import.meta.url),"utf8");
  assert.match(template,/EnableIpCertificate:\s+Type: String\s+Default: 'false'/);
  assert.match(template,/ValidateIp: !Equals \[!Ref EnableIpCertificate, 'true'\]/);
  assert.match(template,/CertificateChallenge:\s+Type: AWS::EC2::SecurityGroupIngress\s+Condition: ValidateIp/);
  assert.match(template,/FromPort: 80\s+ToPort: 80\s+CidrIp: 0\.0\.0\.0\/0/);
  assert.match(template,/FromPort: 443, ToPort: 443, CidrIp: !Sub '\$\{OperatorIPv4\}\/32'/);
});

test("regional EC2 checks reject unavailable, missing, paid or incompatible images",()=>{
  const region = "us-east-1";
  const app = "ami-00000000000000001", runner = "ami-00000000000000002";
  const images = [app,runner].map(ImageId=>({ImageId,Architecture:"x86_64",State:"available",PlatformDetails:"Linux/UNIX"}));
  let eligible = true;
  const read = (service,operation,...args)=>{
    assert.equal(service,"ec2");
    assert.deepEqual(args.slice(-4),["--filters","Name=free-tier-eligible,Values=true","--region",region]);
    if (operation === "describe-instance-types") {
      assert.deepEqual(args.slice(0,2),["--instance-types","t3.small"]);
      return {InstanceTypes:[{InstanceType:"t3.small",FreeTierEligible:eligible}]};
    }
    assert.equal(operation,"describe-images");
    assert.deepEqual(args.slice(0,5),["--owners","self","--image-ids",app,runner]);
    return {Images:images};
  };
  const run = ()=>checkHosts(region,app,runner,read);
  run();
  assert.throws(()=>checkHosts(region,app,app,read));
  eligible = false;
  assert.throws(run,/t3.small/);
  eligible = true;
  const original = images.pop();
  assert.throws(run,/AMIs/);
  for (const change of [{Architecture:"arm64"},{State:"pending"},{ProductCodes:[{}]},{PlatformDetails:"Windows"}]) {
    images[1] = {...original,...change};
    assert.throws(run,/AMIs/);
  }
});
