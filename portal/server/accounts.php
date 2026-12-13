<?php
declare(strict_types=1);

function account_current(PortalDb $db, int $id): array|false {
    query($db,"UPDATE users SET status=CASE WHEN email IS NULL OR email_verified=1 THEN 'active' ELSE 'pending' END,suspended_until=NULL WHERE id=? AND status='suspended' AND suspended_until IS NOT NULL AND suspended_until<=?",[$id,time()]);
    return query($db,'SELECT * FROM users WHERE id=?',[$id])->fetch();
}
function account_public(array $row): array { return ['id'=>(int)$row['id'],'username'=>$row['username'],'role'=>$row['role']]; }
function account_password(mixed $value): string {
    if(!is_string($value)||strlen($value)<15||strlen($value)>72||str_contains($value,"\0"))reject('Parola trebuie să aibă între 15 și 72 de octeți.');
    return $value;
}
function account_email(mixed $value): string {
    $value=strtolower(bounded($value??'',254));
    if(!filter_var($value,FILTER_VALIDATE_EMAIL)||preg_match('/[^\x21-\x7e]/',$value))reject('Introdu o adresă de e-mail validă.');
    return $value;
}
function account_username(mixed $value): string {
    $value=bounded($value??'',64);
    if(!preg_match('/^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/D',$value))reject('Numele trebuie să aibă 3–64 de caractere: litere, cifre, punct, cratimă sau underscore.');
    return $value;
}
function account_smtp(array $config): ?array {
    $path=$config['dataDir'].'/mail.json';if(!is_file($path))return null;
    try{$data=json_decode(file_get_contents($path),true,8,JSON_THROW_ON_ERROR);}catch(Throwable $ignored){return null;}
    if(!is_array($data)||!is_string($data['host']??null)||!preg_match('/^[a-zA-Z0-9][a-zA-Z0-9.-]{1,252}$/D',$data['host'])||!in_array($data['port']??null,[465,587],true)||!in_array($data['security']??null,['ssl','tls'],true)||!filter_var($data['username']??'',FILTER_VALIDATE_EMAIL)||!is_string($data['password']??null)||$data['password']===''||strlen($data['password'])>4096||!filter_var($data['from']??$data['username'],FILTER_VALIDATE_EMAIL))return null;
    if(PHP_OS_FAMILY!=='Windows'&&!chmod($path,0600))return null;
    return $data;
}
function account_mail_ready(array $config): bool {
    return (($config['development']??false)&&in_array(parse_url($config['baseUrl'],PHP_URL_HOST),['localhost','127.0.0.1'],true)) || account_smtp($config)!==null || (function_exists('mail') && filter_var($config['mailFrom']??'',FILTER_VALIDATE_EMAIL));
}
function account_email_link(array $config,string $email,string $purpose,string $raw): bool {
    $url=rtrim($config['baseUrl'],'/').'/' . ($purpose==='verify'?'#verify=':'#reset=') . $raw;
    $subject=$purpose==='verify'?'Confirmă contul TuxPlayerX':'Resetarea parolei TuxPlayerX';
    $text=($purpose==='verify'?"Confirmă adresa de e-mail pentru contul TuxPlayerX. Link valabil 24 de ore:":"Ai solicitat resetarea parolei TuxPlayerX. Link valabil 30 de minute:")."\n\n".$url."\n\nDacă nu ai solicitat această acțiune, ignoră mesajul.\n";
    if(($config['development']??false) && in_array(parse_url($config['baseUrl'],PHP_URL_HOST),['localhost','127.0.0.1'],true)){
        $dir=$config['dataDir'].'/test-mail';if(!is_dir($dir))mkdir($dir,0700);
        $path=$dir.'/'.bin2hex(random_bytes(12)).'.json';file_put_contents($path,json_encode(['to'=>$email,'purpose'=>$purpose,'link'=>$url],JSON_THROW_ON_ERROR));chmod($path,0600);return true;
    }
    if(!account_mail_ready($config))return false;
    if($smtp=account_smtp($config)){
        foreach(['Exception.php','PHPMailer.php','SMTP.php'] as $file)require_once __DIR__.'/vendor/phpmailer/phpmailer/src/'.$file;
        try{
            $mailer=new \PHPMailer\PHPMailer\PHPMailer(true);$mailer->isSMTP();
            $mailer->Host=$smtp['host'];$mailer->Port=$smtp['port'];$mailer->SMTPAuth=true;$mailer->Username=$smtp['username'];$mailer->Password=$smtp['password'];
            $mailer->SMTPSecure=$smtp['security']==='ssl'?\PHPMailer\PHPMailer\PHPMailer::ENCRYPTION_SMTPS:\PHPMailer\PHPMailer\PHPMailer::ENCRYPTION_STARTTLS;
            $mailer->SMTPOptions=['ssl'=>['verify_peer'=>true,'verify_peer_name'=>true,'allow_self_signed'=>false]];
            $mailer->Timeout=10;$mailer->Timelimit=15;$mailer->SMTPDebug=0;$mailer->CharSet='UTF-8';$mailer->Encoding='base64';
            $mailer->setFrom($smtp['from']??$smtp['username'],'TuxPlayerX');$mailer->addAddress($email);$mailer->Subject=$subject;$mailer->Body=$text;
            return $mailer->send();
        }catch(Throwable $ignored){return false;}
    }
    // Both addresses are validated; no user-controlled subject, headers or sendmail arguments.
    return @mail($email,'=?UTF-8?B?'.base64_encode($subject).'?=',$text,['From'=>'TuxPlayerX <'.$config['mailFrom'].'>','Content-Type'=>'text/plain; charset=UTF-8','MIME-Version'=>'1.0']);
}
function account_issue_token(PortalDb $db,array $config,int $id,string $email,string $purpose): bool {
    $raw=token();$digest=hash('sha256',$raw);
    query($db,'DELETE FROM account_tokens WHERE user_id=? AND purpose=?',[$id,$purpose]);
    query($db,'INSERT INTO account_tokens(token_hash,user_id,purpose,expires_at) VALUES(?,?,?,?)',[$digest,$id,$purpose,time()+($purpose==='verify'?86400:1800)]);
    if(account_email_link($config,$email,$purpose,$raw))return true;
    query($db,'DELETE FROM account_tokens WHERE token_hash=?',[$digest]);return false;
}
function account_create(PortalDb $db,string $username,string $email,string $password): int {
    if(query($db,'SELECT id FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE',[$username,$email])->fetch())return 0;
    try {query($db,"INSERT INTO users(username,password_hash,email,role,status,created_at) VALUES(?,?,?,'user','pending',?)",[$username,password_hash($password,PASSWORD_DEFAULT),$email,time()]);}
    catch(Throwable $error){if(query($db,'SELECT id FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE',[$username,$email])->fetch())return 0;throw $error;}
    return (int)$db->connection->lastInsertRowID();
}
function account_anonymous_routes(PortalDb $db,array $config,string $route,string $method,array $body,string $ip,string $key): void {
    if($method!=='POST')return;
    $generic=['ok'=>true,'message'=>'Dacă datele corespund unui cont eligibil, vei primi un e-mail. Verifică și folderul Spam.'];
    if($route==='register'){
        limit_requests($db,'signup-ip:'.$ip,5,3600);limit_requests($db,'signup-global',100,3600);
        if(!account_mail_ready($config))reject('Înregistrarea este temporar indisponibilă: serviciul de e-mail nu este configurat.',503);
        $username=account_username($body['username']??null);$email=account_email($body['email']??null);$password=account_password($body['password']??null);
        limit_requests($db,'signup-email:'.hash_hmac('sha256',$email,$key),3,86400);
        if(query($db,'SELECT COUNT(*) FROM users')->fetchColumn()>=10000)reject('Înregistrarea este temporar indisponibilă.',503);
        $id=account_create($db,$username,$email,$password);
        if($id&&!account_issue_token($db,$config,$id,$email,'verify')){query($db,"DELETE FROM users WHERE id=? AND status='pending'",[$id]);reject('Mesajul nu a putut fi trimis. Încearcă mai târziu.',503);}
        reply($generic);
    }
    if(in_array($route,['forgot-password','resend-verification'],true)){
        limit_requests($db,'account-mail:'.$ip,10,3600);
        $email=account_email($body['email']??null);limit_requests($db,'account-mail-to:'.hash_hmac('sha256',$email,$key),3,3600);
        $row=query($db,'SELECT * FROM users WHERE email=? COLLATE NOCASE',[$email])->fetch();
        if($row && (($route==='forgot-password' && (int)$row['email_verified']===1 && $row['status']==='active') || ($route==='resend-verification' && $row['status']==='pending'))){
            account_issue_token($db,$config,(int)$row['id'],$email,$route==='forgot-password'?'reset':'verify');
        }
        reply($generic);
    }
    if(in_array($route,['verify-email','reset-password'],true)){
        limit_requests($db,'token-use:'.$ip,20,900);
        $raw=$body['token']??'';if(!is_string($raw)||!preg_match('/^[a-f0-9]{64}$/D',$raw))reject('Link invalid sau expirat. Solicită un link nou.');
        $purpose=$route==='verify-email'?'verify':'reset';$password=$purpose==='reset'?account_password($body['password']??null):null;
        $db->exec('BEGIN IMMEDIATE');
        $row=query($db,'SELECT u.*,t.token_hash FROM account_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.purpose=? AND t.expires_at>=?',[hash('sha256',$raw),$purpose,time()])->fetch();
        if(!$row || ($purpose==='verify' && $row['status']!=='pending') || ($purpose==='reset' && ($row['status']!=='active'||!(int)$row['email_verified']))){$db->exec('ROLLBACK');reject('Link invalid sau expirat. Solicită un link nou.');}
        if($purpose==='verify')query($db,"UPDATE users SET email_verified=1,status='active' WHERE id=?",[$row['id']]);
        else query($db,'UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?',[password_hash($password,PASSWORD_DEFAULT),$row['id']]);
        query($db,'DELETE FROM account_tokens WHERE user_id=? AND purpose=?',[$row['id'],$purpose]);
        $db->exec('COMMIT');
        if($purpose==='reset'){$_SESSION=[];session_regenerate_id(true);$_SESSION['csrf']=token();reply(['ok'=>true,'csrf'=>$_SESSION['csrf']]);}
        reply(['ok'=>true]);
    }
}
function account_admin_routes(PortalDb $db,array $config,string $route,string $method,array $body,array $admin): void {
    if(!str_starts_with($route,'admin/'))return;
    if($admin['role']!=='admin')reject('Acces rezervat administratorului.',403);
    if($route==='admin/users' && $method==='GET'){
        $items=query($db,'SELECT id,username,email,role,status,suspended_until AS suspendedUntil,email_verified AS emailVerified,created_at AS createdAt,(SELECT COUNT(*) FROM devices d WHERE d.owner_id=u.id) AS deviceCount,(SELECT COUNT(*) FROM lines l WHERE l.owner_id=u.id) AS lineCount FROM users u ORDER BY id DESC LIMIT 1000')->fetchAll();
        reply(['users'=>$items,'mailConfigured'=>account_mail_ready($config),'nativeMailAvailable'=>function_exists('mail')]);
    }
    if($method!=='POST')reject('Rută necunoscută.',404);
    limit_requests($db,'admin-action:'.$admin['id'],100,3600);
    $password=$body['adminPassword']??'';
    if(!is_string($password)||strlen($password)>256||!password_verify($password,$admin['password_hash']))reject('Confirmă acțiunea cu parola ta de administrator.',403);
    if($route==='admin/create'){
        if(!account_mail_ready($config))reject('Serviciul de e-mail nu este configurat.',503);
        $username=account_username($body['username']??null);$email=account_email($body['email']??null);$newPassword=account_password($body['password']??null);
        $id=account_create($db,$username,$email,$newPassword);if(!$id)reject('Numele sau adresa de e-mail sunt deja utilizate.',409);
        if(!account_issue_token($db,$config,$id,$email,'verify')){query($db,'DELETE FROM users WHERE id=?',[$id]);reject('Mesajul de confirmare nu a putut fi trimis.',503);}
        query($db,'INSERT INTO admin_events(actor_id,target_id,action,created_at) VALUES(?,?,?,?)',[$admin['id'],$id,'create',time()]);reply(['id'=>$id],201);
    }
    if(!in_array($route,['admin/status','admin/delete'],true))reject('Rută necunoscută.',404);
    $id=$body['id']??null;if(!is_int($id)||$id<1)reject('Cont necunoscut.',404);
    $target=query($db,'SELECT * FROM users WHERE id=?',[$id])->fetch();
    if(!$target)reject('Cont necunoscut.',404);
    if($id===(int)$admin['id']||$target['role']==='admin')reject('Contul administratorului este protejat.',409);
    $db->exec('BEGIN IMMEDIATE');
    if($route==='admin/delete'){
        query($db,'DELETE FROM users WHERE id=?',[$id]);$action='delete';
    }else{
        $status=$body['status']??'';$until=$body['suspendedUntil']??null;
        if(!in_array($status,['active','suspended','blocked'],true)||($until!==null&&(!is_int($until)||$until<=time()||$until>time()+366*86400))){$db->exec('ROLLBACK');reject('Stare sau perioadă de suspendare invalidă.');}
        if($status==='active' && $target['email']!==null && !(int)$target['email_verified'])$status='pending';
        query($db,'UPDATE users SET status=?,suspended_until=?,session_version=session_version+1 WHERE id=?',[$status,$status==='suspended'?$until:null,$id]);
        query($db,'DELETE FROM account_tokens WHERE user_id=?',[$id]);$action=$status;
    }
    query($db,'INSERT INTO admin_events(actor_id,target_id,action,created_at) VALUES(?,?,?,?)',[$admin['id'],$id,$action,time()]);
    $db->exec('COMMIT');reply(['ok'=>true]);
}
