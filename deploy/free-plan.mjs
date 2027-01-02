// Read-only check. A successful result describes this instant, not future usage.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const day = 86400000;
export function checkPlan(plan, account, now = Date.now()) {
  if (!/^\d{12}$/.test(account) || plan?.accountId !== account)
    throw Error("Free Plan account does not match the target account");
  if (plan.accountPlanType !== "FREE" || plan.accountPlanStatus !== "ACTIVE")
    throw Error("An active AWS Free Plan is required");
  const credits = plan.accountPlanRemainingCredits;
  if (credits?.unit !== "USD" || !Number.isFinite(credits.amount) || credits.amount <= 0)
    throw Error("Positive USD credits could not be confirmed");
  const expires = plan.accountPlanExpirationDate;
  if (typeof expires !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(expires) || !(Date.parse(expires) > now + day))
    throw Error("Cannot confirm more than 24 hours before plan expiry");
}

// Also check the actual prepared images before considering a staging launch.
export function checkHosts(region, app, runner, read) {
  if (!/^[a-z]{2}-[a-z]+-\d+$/.test(region) || app === runner ||
      ![app,runner].every(id => /^ami-[0-9a-f]{17}$/.test(id)))
    throw Error("Provide a region and two distinct AMI IDs");
  const eligible = ["--filters","Name=free-tier-eligible,Values=true","--region",region];
  const types = read("ec2","describe-instance-types","--instance-types","t3.small",...eligible);
  if (!types.InstanceTypes?.some(t => t.InstanceType === "t3.small" && t.FreeTierEligible === true))
    throw Error("Cannot confirm t3.small eligibility in this region");
  const {Images} = read("ec2","describe-images","--owners","self","--image-ids",app,runner,...eligible);
  for (const id of [app,runner]) {
    const image = Images?.find(i => i.ImageId === id);
    if (image?.Architecture !== "x86_64" || image.State !== "available" ||
        image.PlatformDetails !== "Linux/UNIX" || image.ProductCodes?.length)
      throw Error("Both prepared AMIs must be available, eligible x86-64 Linux images without product codes");
  }
}

function read(...args) {
  return JSON.parse(execFileSync("aws",[...args,"--output","json","--no-cli-pager"],{
    encoding:"utf8",timeout:30000,stdio:["ignore","pipe","inherit"],
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [account,...hosts] = process.argv.slice(2);
  try {
    if (![0,3].includes(hosts.length)) throw Error("Usage: node deploy/free-plan.mjs ACCOUNT [REGION APP_AMI RUNNER_AMI]");
    checkPlan(read("freetier","get-account-plan-state","--region","us-east-1"),account);
    if (hosts.length) checkHosts(...hosts,read);
    console.log(hosts.length ? "Free Plan and EC2 eligibility checks passed." : "Free Plan account check passed. EC2 images were not checked.");
  } catch (error) {
    console.error("AWS preflight stopped.",error.message);
    process.exitCode = 1;
  }
}
