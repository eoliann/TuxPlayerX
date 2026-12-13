<?php
declare(strict_types=1);

// Only this transport opens sockets. Provider bodies, redirects and errors never reach the browser.
function line_public_ip(string $ip): bool {
    if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE)) return false;
    $bytes = inet_pton($ip);
    if (strlen($bytes) === 4) {
        $a=ord($bytes[0]);$b=ord($bytes[1]);
        if ($a===0 || $a>=224 || ($a===100 && $b>=64 && $b<=127) || ($a===198 && in_array($b,[18,19],true))) return false;
    }
    if (strlen($bytes) === 16) {
        // Accept global unicast only; excludes mapped IPv4, NAT64, local and multicast ranges.
        if ((ord($bytes[0]) & 0xe0) !== 0x20) return false;
        if (substr($bytes, 0, 4) === hex2bin('20010000') || substr($bytes, 0, 2) === hex2bin('2002')) return false;
    }
    return true;
}
function line_target(string $url, ?callable $resolver = null): array {
    if (strlen($url) > 8192 || preg_match('/[\x00-\x20\x7f\\\\]/', $url)) throw new RuntimeException('blocked');
    $p = parse_url($url);
    if(is_array($p)&&isset($p['scheme']))$p['scheme']=strtolower($p['scheme']);
    if (!$p || !in_array($p['scheme'] ?? '', ['http','https'], true) || empty($p['host']) || isset($p['user']) || isset($p['pass']) || isset($p['fragment'])) throw new RuntimeException('blocked');
    $host = strtolower(trim($p['host'], '[]')); $port = $p['port'] ?? ($p['scheme'] === 'https' ? 443 : 80);
    if ($port < 80 || in_array($port, [135,139,445,465,587,2049,2375,2376,3306,5432,6379,11211,27017], true)) throw new RuntimeException('blocked');
    if (filter_var($host, FILTER_VALIDATE_IP)) $ips = [$host];
    else {
        if (!preg_match('/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/D', $host)) throw new RuntimeException('blocked');
        $records = $resolver ? $resolver($host) : @dns_get_record($host, DNS_A | DNS_AAAA);
        $ips = []; foreach ($records ?: [] as $record) if (isset($record['ip']) || isset($record['ipv6'])) $ips[] = $record['ip'] ?? $record['ipv6'];
    }
    if (!$ips) throw new RuntimeException('dns_unavailable');
    foreach ($ips as $ip) if (!line_public_ip($ip)) throw new RuntimeException('blocked');
    // Pin the validated address; socket creation cannot trigger a second DNS lookup.
    return [$p, $host, $port, $ips[0]];
}
function line_http(string $url, array $headers, float $deadline, int $redirects = 0): array {
    if ($redirects > 3 || microtime(true) >= $deadline) throw new RuntimeException('timeout');
    [$p,$host,$port,$ip] = line_target($url);
    $context = stream_context_create(['ssl'=>['peer_name'=>$host,'verify_peer'=>true,'verify_peer_name'=>true,'allow_self_signed'=>false,'SNI_enabled'=>true]]);
    $address = (str_contains($ip, ':') ? '[' . $ip . ']' : $ip) . ':' . $port;
    $socket = @stream_socket_client(($p['scheme'] === 'https' ? 'tls' : 'tcp') . '://' . $address, $errno, $error, min(4, max(.1,$deadline-microtime(true))), STREAM_CLIENT_CONNECT, $context);
    if (!$socket) throw new RuntimeException('connection_failed');
    try {
        stream_set_timeout($socket, max(1,(int)min(4,$deadline-microtime(true))));
        $hostHeader = (str_contains($host, ':') ? '[' . $host . ']' : $host) . (isset($p['port']) ? ':' . $port : '');
        $path = ($p['path'] ?? '/') ?: '/'; $path .= isset($p['query']) ? '?' . $p['query'] : '';
        $request = 'GET ' . $path . " HTTP/1.1\r\nHost: " . $hostHeader . "\r\n" . (isset($headers['User-Agent']) ? '' : "User-Agent: TuxPlayerX/2.0\r\n") . "Accept: */*\r\nAccept-Encoding: identity\r\nConnection: close\r\n";
        foreach ($headers as $name=>$value) { if (preg_match('/[\r\n]/', $name . $value)) throw new RuntimeException('blocked'); $request .= $name . ': ' . $value . "\r\n"; }
        if (fwrite($socket,$request . "\r\n") === false) throw new RuntimeException('unavailable');
        $head = ''; while (!str_contains($head,"\r\n\r\n")) {
            if (strlen($head)>32768 || microtime(true)>$deadline) throw new RuntimeException('timeout');
            $part = fgets($socket,8192); if ($part === false) throw new RuntimeException('unavailable'); $head .= $part;
        }
        if (!preg_match('~^HTTP/1\.[01] ([0-9]{3})~',$head,$match)) throw new RuntimeException('unavailable');
        $status=(int)$match[1]; $responseHeaders=[];
        foreach (explode("\r\n",trim($head)) as $row) if (str_contains($row,':')) { [$name,$value]=explode(':',$row,2); $responseHeaders[strtolower(trim($name))]=trim($value); }
        if (in_array($status,[301,302,303,307,308],true) && isset($responseHeaders['location'])) {
            $location=$responseHeaders['location'];
            if (str_starts_with($location,'//')) $location=$p['scheme'].':'.$location;
            elseif (!preg_match('~^[a-z][a-z0-9+.-]*:~i',$location)) $location=$p['scheme'].'://'.$hostHeader.(str_starts_with($location,'/')?'':rtrim(dirname($p['path']??'/'),'/').'/').$location;
            // Credentials and MAC cookies must never follow a cross-origin redirect.
            $next=parse_url($location);
            if (($next['host']??'')!==$p['host'] || ($next['port']??(($next['scheme']??'')==='https'?443:80))!==$port || ($next['scheme']??'')!==$p['scheme']) $headers=[];
            fclose($socket); $socket=null;
            return line_http($location,$headers,$deadline,$redirects+1);
        }
        return ['status'=>$status]+line_read_body($socket,$responseHeaders,$deadline);
    } finally { if(is_resource($socket))fclose($socket); }
}
function line_read_body($socket,array $responseHeaders,float $deadline): array {
    $body='';$limit=4*1024*1024;
    $chunked = strtolower($responseHeaders['transfer-encoding']??'')==='chunked';
    $length=isset($responseHeaders['content-length'])&&ctype_digit($responseHeaders['content-length'])?(int)$responseHeaders['content-length']:null;
    while (!feof($socket) && strlen($body)<$limit && ($chunked||$length===null||strlen($body)<$length)) {
        if (microtime(true)>$deadline) throw new RuntimeException('timeout');
        $size=8192;
        if ($chunked) {
            $row=fgets($socket,128); if ($row===false || !preg_match('/^[a-f0-9]+(?:;[^\r\n]*)?\r\n$/i',$row)) throw new RuntimeException('unavailable');
            $size=(int)hexdec(explode(';',trim($row))[0]);if($size===0)break;
        }
        $remaining=min($size,$limit-strlen($body),!$chunked&&$length!==null?max(0,$length-strlen($body)):$limit);$received=0;
        do { $part=fread($socket,min(8192,$remaining-$received)); if($part===false || ($part===''&&!feof($socket)))throw new RuntimeException('timeout');$body.=$part;$received+=strlen($part); } while($chunked && $received<$remaining && !feof($socket));
        if($chunked){if($received<$size)break;if(fread($socket,2)!=="\r\n")throw new RuntimeException('unavailable');}
    }
    $truncated=strlen($body)>=$limit||(!$chunked&&$length!==null&&strlen($body)<$length);
    if(strtolower($responseHeaders['content-encoding']??'')==='gzip'){
        $decoded=function_exists('gzdecode')?@gzdecode($body,$limit+1):false;if($decoded===false)throw new RuntimeException('invalid_response');
        $truncated=strlen($decoded)>$limit;$body=substr($decoded,0,$limit);
    }
    return ['body'=>$body,'truncated'=>$truncated];
}
function line_expiry(mixed $value): ?string {
    if (!is_scalar($value) || (string)$value==='') return null;
    if (in_array(strtolower((string)$value),['0','-1','null','unlimited','never'],true)) return 'Unlimited';
    $stamp=is_numeric($value)?(int)$value:strtotime((string)$value);
    return $stamp && $stamp>0 ? gmdate('Y-m-d',$stamp):null;
}
function line_health(array $sub, ?callable $transport = null): array {
    $deadline=microtime(true)+18;
    $fetch=$transport??fn(string $url,array $headers=[])=>line_http($url,$headers,$deadline);
    $result=['status'=>'unknown','expiresAt'=>null,'channelCount'=>null,'reason'=>'invalid_playlist'];
    try {
        if ($sub['type']==='m3u') {
            $url=$sub['url']; $p=parse_url($url);parse_str($p['query']??'',$params);
            if (!empty($params['username']) && !empty($params['password'])) {
                $api=$p['scheme'].'://'.$p['host'].(isset($p['port'])?':'.$p['port']:'').rtrim(dirname($p['path']??'/'),'/').'/player_api.php?'.http_build_query(['username'=>$params['username'],'password'=>$params['password']]);
                try { $r=$fetch($api,[]);$account=json_decode($r['body'],true,16)['user_info']??null;
                    if(is_array($account)){
                        $result['expiresAt']=line_expiry($account['exp_date']??null);
                        if(is_numeric($account['exp_date']??null)&&(int)$account['exp_date']>0&&(int)$account['exp_date']<=time()){$result['status']='expired';$result['reason']='account_expired';return $result;}
                        if(($account['auth']??1)==0 || in_array(strtolower((string)($account['status']??'')),['expired','disabled','banned','blocked','inactive'],true)){$result['status']=strtolower((string)($account['status']??''))==='expired'?'expired':'unavailable';$result['reason']=($account['auth']??1)==0?'credentials_rejected':($result['status']==='expired'?'account_expired':'account_disabled');return $result;}
                    }
                } catch(Throwable $ignored) {}
            }
            if($result['expiresAt'] && $result['expiresAt']!=='Unlimited' && $result['expiresAt']<gmdate('Y-m-d')){$result['status']='expired';$result['reason']='account_expired';return $result;}
            $r=$fetch($url,[]);
            if($r['status']<200 || $r['status']>=300){$result['status']='unavailable';$result['reason']=in_array($r['status'],[401,403,404,429],true)?'http_'.$r['status']:($r['status']>=500?'http_5xx':'http_other');return $result;}
            $text=ltrim($r['body'],"\xef\xbb\xbf \r\n\t");
            if(!str_starts_with($text,'#EXTM3U'))return $result;
            preg_match_all('~^[\t ]*https?://[^\s]+~mi',$text,$channels);
            $count=count($channels[0]);$result['status']=$count>0?'functional':'unknown';$result['reason']=$count>0?'catalogue_ok':'empty_catalogue';$result['channelCount']=!empty($r['truncated'])?null:$count;
            return $result;
        }
        $p=parse_url($sub['portalUrl']);$origin=$p['scheme'].'://'.$p['host'].(isset($p['port'])?':'.$p['port']:'');$path=rtrim($p['path']??'','/');
        if(str_ends_with($path,'/server/load.php'))$candidates=[$origin.$path];
        elseif(str_ends_with($path,'/c'))$candidates=[$origin.substr($path,0,-2).'/server/load.php'];
        else $candidates=[$origin.$path.'/server/load.php',$origin.$path.'/stalker_portal/server/load.php'];
        $headers=['Cookie'=>'mac='.$sub['macAddress'].'; stb_lang=en; timezone=Europe/Bucharest','X-User-Agent'=>'Model: MAG254; Link: Ethernet','User-Agent'=>'Mozilla/5.0 (QtEmbedded; U; Linux; en-US) AppleWebKit/533.3 (KHTML, like Gecko) MAG254 stbapp ver: 4 rev: 2721 Mobile Safari/533.3'];
        $device=strtoupper(hash('sha256',$sub['macAddress']));
        $profileParams=['hd'=>'1','ver'=>'ImageDescription: 0.2.18-r23-254; ImageDate: Wed Mar 18 18:09:40 EET 2015; PORTAL version: 5.6.6; API Version: JS API version: 328; STB API version: 134; Player Engine version: 0x566','num_banks'=>'2','sn'=>substr($device,0,13),'stb_type'=>'MAG254','image_version'=>'218','video_out'=>'hdmi','device_id'=>$device,'device_id2'=>$device,'signature'=>strtoupper(hash('sha256',$sub['macAddress'].$device)),'auth_second_step'=>'1','hw_version'=>'1.7-BD-00','not_valid_token'=>'0'];
        foreach(array_unique($candidates) as $endpoint){
            $call=function(string $type,string $action)use($fetch,$endpoint,&$headers,$profileParams){$params=['type'=>$type,'action'=>$action,'JsHttpRequest'=>'1-xml'];if($action==='get_profile')$params+=$profileParams;if($action==='handshake')$params['token']='';$r=$fetch($endpoint.'?'.http_build_query($params),$headers);if($r['status']<200||$r['status']>=300)throw new RuntimeException('unavailable');$j=json_decode($r['body'],true,32);return is_array($j)?($j['js']??$j['data']??$j):[];};
            try {
                $j=$call('stb','handshake');$token=$j['token']??$j['access_token']??null;if(!is_string($token)||strlen($token)>4096||preg_match('/[\r\n]/',$token))continue;
                $headers['Authorization']='Bearer '.$token;
                $profile=$call('stb','get_profile');
                if(!empty($profile['blocked']) || !empty($profile['block_msg'])){$result['status']='unavailable';$result['reason']='account_disabled';return $result;}
                try{$info=$call('account_info','get_main_info');}catch(Throwable $ignored){$info=[];}
                foreach(['end_date','expire_billing_date','exp_date','expire_date','tariff_plan_until'] as $field){$value=$info[$field]??$profile[$field]??null;if($value!==null){$result['expiresAt']=line_expiry($value);if($result['expiresAt'])break;}}
                if($result['expiresAt'] && $result['expiresAt']!=='Unlimited' && $result['expiresAt']<gmdate('Y-m-d')){$result['status']='expired';$result['reason']='account_expired';return $result;}
                $items=$call('itv','get_all_channels');$items=$items['data']??$items;
                if(is_array($items)){ $count=0;foreach($items as $item)if(is_array($item)&&!empty($item['cmd']))$count++;$result['channelCount']=$count;$result['status']=$count?'functional':'unknown';$result['reason']=$count?'catalogue_ok':'empty_catalogue';return $result; }
            }catch(Throwable $ignored){}
        }
        $result['status']='unknown';$result['reason']='portal_handshake_failed';return $result;
    } catch(Throwable $error) { $result['status']='unknown';$result['reason']=in_array($error->getMessage(),['blocked','timeout','dns_unavailable','connection_failed','invalid_response'],true)?$error->getMessage():'network_error';return $result; }
}
