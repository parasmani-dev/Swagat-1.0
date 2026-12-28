// Public credentials for the explicitly enabled fictional-data demonstration.
export const DEMO_PASSWORD = '123456';
export const DEMO_ACCOUNTS = Object.freeze([
  {email:'supervisor@swagat.demo',name:'Demo Supervisor',role:'supervisor'},
  {email:'nurse@swagat.demo',name:'Nisha Pillai',role:'triage',staffId:'NUR001'},
  {email:'patient1@swagat.demo',name:'Neel Shah',role:'patient',patientId:'200001'},
  {email:'patient2@swagat.demo',name:'Ira Patel',role:'patient',patientId:'200002'},
  {email:'patient3@swagat.demo',name:'Aarav Sen',role:'patient',patientId:'200003'},
  {email:'patient4@swagat.demo',name:'Tara Kapoor',role:'patient',patientId:'200004'},
  {email:'patient5@swagat.demo',name:'Rehan Bose',role:'patient',patientId:'200005'},
]);
export const isDemoEmail = email => DEMO_ACCOUNTS.some(account=>account.email===email);
