import { Accounts } from 'meteor/accounts-base';

// 於 Server 與 Client 同步禁止客戶端直接呼叫 Accounts.createUser 建立帳號；
// 所有合法註冊皆須透過伺服器端 PTT / 巴哈姆特驗證流程或既有封存帳號之 Google OAuth 登入。
Accounts.config({
  forbidClientAccountCreation: true
});
