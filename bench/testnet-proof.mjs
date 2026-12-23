import * as S from '@stellar/stellar-sdk';
import { recoveryPlan, verifyBeforeSigning, DuplicateGuard, reservePlan } from '../src/index.mjs';
const H='https://horizon-testnet.stellar.org';
const sender=S.Keypair.random(), recipient=S.Keypair.random(), missing=S.Keypair.random();
for (const kp of [sender,recipient]) {
  const r=await fetch(`https://friendbot.stellar.org?addr=${kp.publicKey()}`);
  console.log('friendbot',kp.publicKey().slice(0,8),r.status);
}
const acct=async id=>(await (await fetch(`${H}/accounts/${id}`)).json());
const sAcct=await acct(sender.publicKey());
const diag={hash:'testnet-operator-run',memo:'sb-proof',source:sender.publicKey(),operations:[
 {index:0,type:'payment',class:'op_no_destination',destination:missing.publicKey(),asset:'XLM',amount:'5'},
 {index:1,type:'payment',class:'op_no_destination',destination:missing.publicKey(),asset:'XLM',amount:'7'},
 {index:2,type:'payment',class:'success',destination:recipient.publicKey(),asset:'XLM',amount:'3'}]};
const plan=recoveryPlan(diag,{sequences:{[sender.publicKey()]:sAcct.sequence},networkPassphrase:S.Networks.TESTNET});
console.log('steps',plan.steps.map(s=>s.action+':'+(s.payments?.[0]?.amount??'')));
const states={[sender.publicKey()]:{exists:true,xlm:10000,balances:{},trustlines:{},subentryCount:0},
 [recipient.publicKey()]:{exists:true,xlm:10000,balances:{},trustlines:{},subentryCount:0}};
const guard=new DuplicateGuard(null);
const reserved=reservePlan(plan,guard,'testnet-operator');
const v=verifyBeforeSigning(plan,{currentSequences:{[sender.publicKey()]:sAcct.sequence},states,guard,reservationIds:reserved.reservationIds,diag});
console.log('verifyBeforeSigning ok=',v.ok,v.warning);
const hashes=[];
for (const step of plan.steps) {
  const tx=S.TransactionBuilder.fromXDR(step.xdr,S.Networks.TESTNET);
  tx.sign(sender); // signer outside SettleBack, same operator process: private key never enters the product
  const r=await fetch(`${H}/transactions`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({tx:tx.toEnvelope().toXDR('base64')})});
  const j=await r.json();
  console.log(step.action,'submit',r.status,j.hash||JSON.stringify(j.extras?.result_codes));
  if(j.hash)hashes.push({action:step.action,hash:j.hash,ledger:j.ledger});
}
console.log(JSON.stringify({sender:sender.publicKey(),recipient:recipient.publicKey(),missing:missing.publicKey(),hashes},null,2));
