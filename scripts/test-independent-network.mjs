import fs from 'node:fs';import path from 'node:path';import {execFileSync} from 'node:child_process';
const dir=path.resolve('.build/independent-network');fs.mkdirSync(dir,{recursive:true});
const run=(bin,args)=>execFileSync(bin,args,{stdio:'pipe'}),file=name=>path.join(dir,name),password='fixture-independent-only';
for(const name of ['ca.p12','server.p12','trust.p12'])try{fs.unlinkSync(file(name));}catch{}
run('keytool',['-genkeypair','-alias','ca','-keyalg','RSA','-keysize','2048','-validity','30','-dname','CN=Fleet disposable fixture CA','-ext','BC=ca:true','-keystore',file('ca.p12'),'-storepass',password,'-keypass',password,'-noprompt']);
run('keytool',['-exportcert','-rfc','-alias','ca','-keystore',file('ca.p12'),'-storepass',password,'-file',file('ca.pem')]);
run('keytool',['-genkeypair','-alias','server','-keyalg','RSA','-keysize','2048','-validity','30','-dname','CN=fixture.duckdns.org','-keystore',file('server.p12'),'-storepass',password,'-keypass',password,'-noprompt']);
run('keytool',['-certreq','-alias','server','-keystore',file('server.p12'),'-storepass',password,'-file',file('request.pem')]);
run('keytool',['-gencert','-rfc','-alias','ca','-keystore',file('ca.p12'),'-storepass',password,'-infile',file('request.pem'),'-outfile',file('leaf.pem'),'-validity','20','-ext','SAN=dns:fixture.duckdns.org','-ext','EKU=serverAuth','-ext','KU=digitalSignature,keyEncipherment']);
for(const key of ['server.p12','trust.p12'])run('keytool',['-importcert','-alias','ca','-keystore',file(key),'-storepass',password,'-file',file('ca.pem'),'-noprompt']);
run('keytool',['-importcert','-alias','server','-keystore',file('server.p12'),'-storepass',password,'-file',file('leaf.pem'),'-noprompt']);
fs.writeFileSync(file('Context.java'),'package android.content;public class Context{public static final int MODE_PRIVATE=0;public SharedPreferences getSharedPreferences(String name,int mode){throw new UnsupportedOperationException("Network fixture only");}}');
fs.writeFileSync(file('SharedPreferences.java'),'package android.content;public interface SharedPreferences{String getString(String k,String def);Editor edit();interface Editor{Editor putBoolean(String name,boolean value);Editor putString(String name,String value);Editor remove(String name);boolean commit();}}');
fs.writeFileSync(file('IndependentConfig.java'),'package gr.argyrismitsos.fleetserver;import org.json.*;import android.content.Context;public class IndependentConfig{static String random(){byte[] b=new byte[32];new java.security.SecureRandom().nextBytes(b);return java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(b);}static JSONObject read(Context c){return new JSONObject();}static void save(Context c,JSONObject value){}}');
fs.writeFileSync(file('SealedLocalState.java'),'package gr.argyrismitsos.fleetserver;import org.json.*;import android.content.Context;public class SealedLocalState{static JSONObject value=new JSONObject();static JSONObject read(Context c,String n,String a){return value;}static void write(Context c,String n,String a,JSONObject v){value=v;}}');
fs.writeFileSync(file('IndependentNetworkTest.java'),String.raw`package gr.argyrismitsos.fleetserver;
import org.json.*;import java.net.*;import java.io.*;import java.nio.file.*;import java.security.*;import java.security.cert.*;import java.util.*;import java.util.concurrent.*;import javax.net.ssl.*;
public class IndependentNetworkTest {
 static void check(boolean value,String message){if(!value)throw new AssertionError(message);}
 static SSLContext tls;static int port;static final String host="fixture.duckdns.org";
 static byte[] requestBytes(String request)throws Exception{if(!request.toLowerCase(Locale.US).contains("connection:"))request=request.replaceFirst("\\r\\n\\r\\n","\r\nConnection: close\r\n\r\n");try(Socket tcp=new Socket("127.0.0.1",port);SSLSocket socket=(SSLSocket)tls.getSocketFactory().createSocket(tcp,host,port,true)){socket.setSoTimeout(20000);SSLParameters parameters=socket.getSSLParameters();parameters.setEndpointIdentificationAlgorithm("HTTPS");socket.setSSLParameters(parameters);socket.startHandshake();OutputStream out=socket.getOutputStream();out.write(request.getBytes("UTF-8"));out.flush();ByteArrayOutputStream bytes=new ByteArrayOutputStream();byte[] buffer=new byte[4096];int n;while((n=socket.getInputStream().read(buffer))!=-1)bytes.write(buffer,0,n);return bytes.toByteArray();}}
 static String request(String value)throws Exception{return new String(requestBytes(value),"UTF-8");}
 static String largeScript(){StringBuilder text=new StringBuilder();for(int i=0;i<2000;i++)text.append("const staticFixture = 'public repeated asset';\n");return text.toString();}
${fs.readFileSync('scripts/fixtures/IndependentKeepAliveChecks.java.txt','utf8')}
 static void preRoutingSaturation(SSLContext context,String realm)throws Exception{
  IndependentHttps.Handler handler=new IndependentHttps.Handler(){
   public JSONObject api(JSONObject ignored){throw new AssertionError("health must not invoke API");}
   public InputStream asset(String path){throw new AssertionError("health must not read assets");}
   public long revision(){return 0;}public long await(long revision){return 0;}
  };
  InetAddress local=InetAddress.getByName("127.0.0.1");
  try(IndependentHttps origin=new IndependentHttps(context,local,0,realm,handler)){
   origin.start();
   List<Socket> pending=new ArrayList<>();
   try{
    for(int i=0;i<48;i++)pending.add(new Socket(local,origin.port()));
    long until=System.nanoTime()+TimeUnit.SECONDS.toNanos(3);
    while(origin.connectionMetrics().getInt("readers")<48&&System.nanoTime()<until)Thread.sleep(10);
    check(origin.online()&&origin.connectionMetrics().getInt("readers")==48,"acceptor alive with all readers occupied before routing");
    check(origin.connectionMetrics().getInt("apiActive")==0,"API slots are idle");
    ScheduledExecutorService deadlines=Executors.newSingleThreadScheduledExecutor();
    try{
     InetSocketAddress endpoint=new InetSocketAddress(local,origin.port());
     IndependentHttpsWatchdog monitor=new IndependentHttpsWatchdog();
     for(int attempt=0;attempt<3;attempt++){
      IndependentHttpsWatchdog.Result result=IndependentHttpsWatchdog.probe(tls.getSocketFactory(),endpoint,host,deadlines,500);
      check(result==IndependentHttpsWatchdog.Result.TLS_FAILED,"fresh TLS is blocked while all readers are busy");
      monitor.observe(result);
      check(monitor.shouldRecover(result,attempt)==(attempt==2),"require three observed end-to-end failures");
     }
     monitor.recovering(3);
     monitor.observe(IndependentHttpsWatchdog.Result.ACCEPTOR_DOWN);
     check(!monitor.shouldRecover(IndependentHttpsWatchdog.Result.ACCEPTOR_DOWN,120002),"recovery is rate limited");
     origin.retire();
     try(IndependentHttps replacement=new IndependentHttps(context,local,endpoint.getPort(),realm,handler)){
      replacement.start();
      check(IndependentHttpsWatchdog.probe(tls.getSocketFactory(),endpoint,host,deadlines,3000)
       ==IndependentHttpsWatchdog.Result.OK,"same port and trusted TLS health recover");
      check(IndependentHttpsWatchdog.probe(tls.getSocketFactory(),endpoint,"wrong.duckdns.org",deadlines,3000)
       ==IndependentHttpsWatchdog.Result.TLS_IDENTITY_FAILED,"probe does not bypass hostname validation");
     }
    }finally{deadlines.shutdownNow();}
   }finally{for(Socket socket:pending)socket.close();}
  }
  System.out.println("PASS pre-routing reader saturation reproduced while the acceptor is alive and API slots are idle");
 }
 static void retireDuringWrite(SSLContext context,String realm)throws Exception{
  for(int attempt=0;attempt<8;attempt++)rebindDuringWrite(context,realm);
  System.out.println("PASS eight listener-only rebinds preserve blocked mutations and their original responses");
 }
 static void rebindDuringWrite(SSLContext context,String realm)throws Exception{
  int previousPort=port;
  CountDownLatch started=new CountDownLatch(1), finish=new CountDownLatch(1);
  java.util.concurrent.atomic.AtomicInteger writes=new java.util.concurrent.atomic.AtomicInteger();
  IndependentHttps.Handler handler=new IndependentHttps.Handler(){
   public JSONObject api(JSONObject request)throws Exception{
    check(request.getString("method").equals("POST"),"only the original mutation reaches the handler");
    started.countDown();
    check(finish.await(10,TimeUnit.SECONDS),"original operation finishes within test deadline");
    writes.incrementAndGet();
    return IndependentHttps.error(200,"Synthetic committed receipt");
   }
   public InputStream asset(String path){throw new AssertionError("no asset work");}
   public long revision(){return 0;}public long await(long revision){return 0;}
  };
  ExecutorService client=Executors.newSingleThreadExecutor();
  InetAddress local=InetAddress.getByName("127.0.0.1");
  try(IndependentHttps origin=new IndependentHttps(context,local,0,realm,handler)){
   port=origin.port();
   origin.start();
   Future<String> reply=client.submit(()->request("POST /api/status HTTP/1.1\r\nHost: "+host+"\r\nOrigin: "+realm+"\r\nContent-Length: 0\r\n\r\n"));
   try{
    check(started.await(5,TimeUnit.SECONDS),"synthetic request enters handler");
    origin.retire();
    java.lang.reflect.Field acceptorField=IndependentHttps.class.getDeclaredField("acceptor");acceptorField.setAccessible(true);
    check(!((Thread)acceptorField.get(origin)).isAlive(),"retirement completed the accept call before rebinding");
    check(!origin.drained(),"old listener retains the in-flight response");
    try(IndependentHttps replacement=new IndependentHttps(context,local,port,realm,handler)){
     replacement.start();
     check(request("GET /health HTTP/1.1\r\nHost: "+host+"\r\n\r\n").startsWith("HTTP/1.1 200"),"replacement serves while old response drains");
     finish.countDown();
     check(reply.get(5,TimeUnit.SECONDS).contains("Synthetic committed receipt"),"original client receives committed receipt");
     check(writes.get()==1,"mutation completes once without interruption");
    }
   }finally{finish.countDown();}
  }finally{port=previousPort;client.shutdownNow();}
 }
 static void listenerRecovery(SSLContext context,String realm)throws Exception{
  InetAddress loopback=InetAddress.getByName("127.0.0.1");IndependentHttps.Handler handler=new IndependentHttps.Handler(){
   public JSONObject api(JSONObject ignored){throw new AssertionError("health must not invoke API");}
   public InputStream asset(String path){throw new AssertionError("health must not read assets");}
   public long revision(){return 0;}public long await(long revision){return 0;}
  };
  int savedPort=port;
  try(IndependentHttps failed=new IndependentHttps(context,loopback,0,realm,handler)){
   port=failed.port();
   java.lang.reflect.Field listenerField=IndependentHttps.class.getDeclaredField("listener");listenerField.setAccessible(true);
   SSLServerSocket listener=(SSLServerSocket)listenerField.get(failed);listener.setSoTimeout(150);
   failed.start();
   long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(3);
   while(failed.online()&&System.nanoTime()<deadline)Thread.sleep(10);
   check(!failed.online()&&listener.isBound()&&!listener.isClosed(),"failed accept loop is offline even with a bound, open socket");
  }
  try(IndependentHttps recovered=new IndependentHttps(context,loopback,port,realm,handler)){
   recovered.start();
   check(request("GET /health HTTP/1.1\r\nHost: "+host+"\r\n\r\n").startsWith("HTTP/1.1 200"),"same port serves TLS after acceptor failure");
  } finally {port=savedPort;}
  System.out.println("PASS TLS listener liveness and recovery on the same port");
 }
 ${fs.readFileSync('scripts/fixtures/IndependentApiRecoveryChecks.java.txt','utf8')}
 static void staticChecks()throws Exception{
  check(IndependentHttps.acceptsGzip("br, gzip;q=0.8"),"gzip negotiation");check(!IndependentHttps.acceptsGzip("gzip;q=0, *;q=1"),"explicit gzip exclusion wins");check(IndependentHttps.acceptsGzip("*;q=0.5"),"wildcard negotiation");check(!IndependentHttps.acceptsGzip("gzip;q=NaN"),"invalid quality rejected");
  Class<?> type=Class.forName("gr.argyrismitsos.fleetserver.IndependentHttps$StaticAsset");java.lang.reflect.Constructor<?> ctor=type.getDeclaredConstructor(byte[].class,boolean.class);ctor.setAccessible(true);Object asset=ctor.newInstance(largeScript().getBytes("UTF-8"),true);java.lang.reflect.Field field=type.getDeclaredField("gzip");field.setAccessible(true);byte[] compressed=(byte[])field.get(asset);check(compressed.length<largeScript().length()/2,"large static text is compressed");
  ByteArrayOutputStream plain=new ByteArrayOutputStream();try(InputStream in=new java.util.zip.GZIPInputStream(new ByteArrayInputStream(compressed))){byte[] buffer=new byte[4096];int n;while((n=in.read(buffer))!=-1)plain.write(buffer,0,n);}check(new String(plain.toByteArray(),"UTF-8").equals(largeScript()),"gzip restores exact static bytes");
  java.lang.reflect.Method head=IndependentHttps.class.getDeclaredMethod("head",OutputStream.class,int.class,long.class,JSONObject.class);head.setAccessible(true);ByteArrayOutputStream headers=new ByteArrayOutputStream();head.invoke(null,headers,200,10L,new JSONObject().put("Content-Type","application/json").put("Cache-Control","public, max-age=31536000").put("Content-Encoding","gzip"));String privateHeaders=headers.toString("UTF-8").toLowerCase(Locale.US);check(privateHeaders.contains("cache-control: private, no-store")&&!privateHeaders.contains("public, max-age")&&!privateHeaders.contains("content-encoding:"),"private API responses cannot opt into public caching or static gzip");
  System.out.println("PASS static gzip negotiation, exact bytes, quality exclusions and private response cache policy");
 }
 public static void main(String[] args)throws Exception{
  staticChecks();
  final String realm="https://"+host;check(IndependentPolicy.origin(realm+"/").equals(realm),"canonical HTTPS origin");
  for(String bad:new String[]{"http://fixture.duckdns.org","https://fixture.duckdns.org.evil.invalid","https://user@fixture.duckdns.org","https://fixture.duckdns.org:8443","https://fixture.duckdns.org/#fragment","https://fixture.duckdns.org?next=bad","https://fleet-control.pavlosargyris.workers.dev"}){boolean failed=false;try{IndependentPolicy.origin(bad);}catch(Exception expected){failed=true;}check(failed,"reject unsafe endpoint");}
  for(String address:new String[]{"127.0.0.1","192.168.1.2","10.1.2.3","100.64.1.2","169.254.2.2","192.0.2.3","198.51.100.1","203.0.113.1","::1","fd00::1","2001:db8::1"})check(!IndependentPolicy.publicPeer(InetAddress.getByName(address)),"private/test address is not external evidence: "+address);
  check(IndependentPolicy.publicPeer(InetAddress.getByName("8.8.8.8")),"numeric public fixture address");
  check(!IndependentPolicy.api("/api/server/pulse")&&!IndependentPolicy.api("/api/primary/request")&&!IndependentPolicy.api("/api/auth/bootstrap"),"private native/production routes denied");
  Map<String,String> attack=new HashMap<String,String>();attack.put("x-fleet-server-key","spoof");attack.put("cf-connecting-ip","8.8.8.8");attack.put("x-forwarded-for","8.8.8.8");check(IndependentPolicy.safeHeaders(attack).isEmpty(),"cannot spoof internal capability or peer");
  attack.put("origin","https://evil.invalid");boolean csrf=false;try{IndependentPolicy.headers("POST",attack,realm);}catch(IOException expected){csrf=true;}check(csrf,"cross-origin mutation blocked");attack.clear();attack.put("cookie","fc_auth=fixture");csrf=false;try{IndependentPolicy.headers("POST",attack,realm);}catch(IOException expected){csrf=true;}check(csrf,"cookie-only mutation needs same-origin proof");
  KeyStore store=KeyStore.getInstance("PKCS12");try(InputStream in=new FileInputStream(args[0]+"/server.p12")){store.load(in,"fixture-independent-only".toCharArray());}PrivateKey privateKey=(PrivateKey)store.getKey("server","fixture-independent-only".toCharArray());String chain=new String(Files.readAllBytes(Paths.get(args[0],"leaf.pem")),"US-ASCII")+new String(Files.readAllBytes(Paths.get(args[0],"ca.pem")),"US-ASCII");
  JSONObject identity=new JSONObject().put("key",java.util.Base64.getEncoder().encodeToString(privateKey.getEncoded())).put("chain",chain);tls=IndependentTls.context(identity,host,true);AcmeProtocolChecks.run(IndependentAcme.decode(identity.getString("key")),chain,true);
  boolean mismatch=false;try{IndependentTls.chain(identity,"other.duckdns.org",true);}catch(Exception expected){mismatch=true;}check(mismatch,"hostname/SAN mismatch denied");
  JSONObject wrong=new JSONObject(identity.toString()).put("key",IndependentAcme.encoded(IndependentAcme.generate().getPrivate()));mismatch=false;try{IndependentTls.chain(wrong,host,true);}catch(Exception expected){mismatch=true;}check(mismatch,"mismatched TLS key denied");
  // New no-password device-to-device format: cleartext private key, strict
  // hostname + real trusted certificate/private-key proof before installation.
  byte[] plain=IndependentCertificateTransfer.exportPlain(identity,host);
  check(plain.length<65536&&new String(plain,"UTF-8").contains(identity.getString("key"))&&
        new String(plain,"UTF-8").contains("BEGIN CERTIFICATE"),
        "Plain owner-controlled export contains the exact private key and chain");
  JSONObject plainImported=IndependentCertificateTransfer.importPlain(plain,host);
  check(plainImported.getString("key").equals(identity.getString("key"))&&
        plainImported.getString("chain").equals(identity.getString("chain")),
        "Plain import is exact, without password");
  IndependentTls.chain(plainImported,host,true);
  boolean plainRejected=false;
  try{IndependentCertificateTransfer.importPlain(plain,"other.duckdns.org");}
  catch(IOException expected){plainRejected=true;}
  check(plainRejected,"Plain file cannot import for a different DuckDNS name");
  JSONObject wrongPlain=new JSONObject(new String(plain,"UTF-8"))
        .put("key",IndependentAcme.encoded(IndependentAcme.generate().getPrivate()));
  plainRejected=false;
  try{IndependentTls.chain(IndependentCertificateTransfer.importPlain(wrongPlain.toString().getBytes("UTF-8"),host),host,true);}
  catch(Exception expected){plainRejected=true;}
  check(plainRejected,"Even valid-formatted plaintext transfer with wrong TLS key is rejected");
  plainRejected=false;
  try{IndependentCertificateTransfer.importPlain("not a Fleet TLS file".getBytes("UTF-8"),host);}
  catch(IOException expected){plainRejected=true;}
  check(plainRejected,"Malformed plaintext transfer is rejected");
  // Transfer must wrap the real TLS identity offline and fail closed on every mutation.
  String portableCode="fixture-only-very-long-private-passphrase";
  byte[] portable=IndependentCertificateTransfer.encrypt(identity,host,portableCode);
  check(portable.length<65536&&!new String(portable,"UTF-8").contains(identity.getString("key"))&&!new String(portable,"UTF-8").contains("BEGIN CERTIFICATE"),
        "portable HTTPS transfer contains no plaintext private key or certificate");
  JSONObject recovered=IndependentCertificateTransfer.decrypt(portable,host,portableCode);
  check(recovered.getString("key").equals(identity.getString("key"))&&recovered.getString("chain").equals(identity.getString("chain")),
        "certificate and private key decrypt exactly");
  IndependentTls.chain(recovered,host,true);
  for(String passphraseCandidate:new String[]{"wrongpassword00000","another-long-secret-passphrase"}){
      boolean rejected=false;try{IndependentCertificateTransfer.decrypt(portable,host,passphraseCandidate);}
      catch(Exception expected){rejected=true;}check(rejected,"wrong passphrase cannot decrypt");
  }
  boolean rejected=false;
  try{IndependentCertificateTransfer.decrypt(portable,"other.duckdns.org",portableCode);}
  catch(Exception expected){rejected=true;}
  check(rejected,"file cannot be imported for a different DuckDNS hostname");
  JSONObject tampered=new JSONObject(new String(portable,"UTF-8")).put("iterations",1);
  rejected=false;try{IndependentCertificateTransfer.decrypt(tampered.toString().getBytes("UTF-8"),host,portableCode);}
  catch(Exception expected){rejected=true;}check(rejected,"KDF work factor cannot be weakened");
  tampered=new JSONObject(new String(portable,"UTF-8"));
  String ciphertext=tampered.getString("ciphertext");
  byte[] changed=java.util.Base64.getDecoder().decode(ciphertext);changed[changed.length-1]^=1;
  tampered.put("ciphertext",java.util.Base64.getEncoder().encodeToString(changed));
  rejected=false;try{IndependentCertificateTransfer.decrypt(tampered.toString().getBytes("UTF-8"),host,portableCode);}
  catch(Exception expected){rejected=true;}check(rejected,"GCM rejects tampered transfer");
  rejected=false;try{IndependentCertificateTransfer.decrypt(new byte[65537],host,portableCode);}
  catch(Exception expected){rejected=true;}check(rejected,"oversized transfer rejected before PBKDF");
  final java.util.concurrent.atomic.AtomicInteger requests=new java.util.concurrent.atomic.AtomicInteger();
  IndependentHttps server=new IndependentHttps(tls,InetAddress.getByName("127.0.0.1"),0,realm,new IndependentHttps.Handler(){public String assetVersion(){return "fixture-v1";}public boolean immutable(String path){return path.startsWith("assets/v1.0.0/");}public JSONObject routing()throws Exception{return new JSONObject().put("schema",1).put("revision",7).put("activeMode","cloudflare");}public JSONObject api(JSONObject request)throws Exception{requests.incrementAndGet();if(request.getJSONObject("headers").optString("authorization").equals("Bearer fixture-revoked"))return IndependentHttps.error(401,"Synthetic revoked session");check(!request.getJSONObject("headers").has("x-fleet-server-key"),"listener strips spoofed native key");check(!request.optBoolean("independentExternal"),"real localhost connection cannot become external");check(request.optString("independentPeer").equals("127.0.0.1"),"actual TCP peer overrides spoofed forwarding headers");return new JSONObject().put("status",200).put("headers",new JSONObject().put("Content-Type","application/json").put("Access-Control-Allow-Origin","*")).put("body","{\"local\":true}");}public InputStream asset(String name)throws Exception{if(name.equals("assets/v1.0.0/large.js"))return new ByteArrayInputStream(largeScript().getBytes("UTF-8"));if(name.equals("portal.html"))return new ByteArrayInputStream("<h1>Android-owned Web</h1>".getBytes("UTF-8"));if(name.equals("index.html"))return new ByteArrayInputStream("Fleet module".getBytes("UTF-8"));if(name.equals("download/client.apk")||name.equals("vendor/pdfjs/pdf.mjs")||name.equals("vendor/pdfjs/standard_fonts/FoxitSans.pfb"))return new ByteArrayInputStream("fixture private-free asset".getBytes("UTF-8"));throw new FileNotFoundException();}public long revision(){return 0;}public long await(long revision)throws Exception{Thread.sleep(10);return 0;}});port=server.port();preRoutingSaturation(tls,realm);retireDuringWrite(tls,realm);listenerRecovery(tls,realm);apiRecovery(tls,realm);readerRecovery(tls,realm);
  check(!server.online(),"bound socket with no acceptor is offline");
  server.start();check(server.online(),"started TLS acceptor is online");
  boolean duplicate=false;try{server.start();}catch(IllegalStateException alreadyStarted){duplicate=true;}
  check(duplicate,"second service start cannot spawn a duplicate TLS acceptor");
  String discovery=request("GET /fleet-mode.json HTTP/1.1\r\nHost: "+host+"\r\nOrigin: https://fleet-control.pavlosargyris.workers.dev\r\n\r\n");check(discovery.startsWith("HTTP/1.1 200")&&discovery.toLowerCase(Locale.US).contains("access-control-allow-origin: *")&&discovery.contains("\"revision\":7"),"only public mode discovery has credential-free CORS");
  long started=System.nanoTime();try{
   String target="/assets/v1.0.0/large.js",common=" HTTP/1.1\r\nHost: "+host+"\r\nAccept-Encoding: gzip\r\n";
   byte[] compressedResponse=requestBytes("GET "+target+common+"\r\n");String latin=new String(compressedResponse,"ISO-8859-1");int split=latin.indexOf("\r\n\r\n");String responseHeaders=latin.substring(0,split).toLowerCase(Locale.US);byte[] zipped=Arrays.copyOfRange(compressedResponse,split+4,compressedResponse.length);
   check(responseHeaders.contains("content-encoding: gzip")&&responseHeaders.contains("vary: accept-encoding")&&responseHeaders.contains("max-age=31536000, immutable"),"actual TLS serves compressed immutable public code");check(responseHeaders.contains("content-length: "+zipped.length),"wire gzip Content-Length is exact");
   String etag=responseHeaders.split("etag: ")[1].split("\r\n")[0];String notModified=request("GET "+target+common+"If-None-Match: "+etag+"\r\n\r\n");check(notModified.startsWith("HTTP/1.1 304")&&notModified.endsWith("\r\n\r\n"),"conditional gzip request has no body");
   String headOnly=request("HEAD "+target+common+"\r\n");check(headOnly.endsWith("\r\n\r\n")&&headOnly.toLowerCase(Locale.US).contains("content-length: "+zipped.length),"HEAD uses the negotiated representation length without a body");
   String identityResponse=request("GET "+target+" HTTP/1.1\r\nHost: "+host+"\r\nAccept-Encoding: gzip;q=0, *;q=1\r\n\r\n");check(!identityResponse.toLowerCase(Locale.US).contains("content-encoding:")&&identityResponse.endsWith(largeScript()),"uncompressed clients receive exact fallback bytes");

   String ok=request("GET /api/status HTTP/1.1\r\nHost: "+host+"\r\nX-Fleet-Server-Key: spoof\r\nX-Forwarded-For: 8.8.8.8\r\nConnection: close\r\n\r\n");check(ok.startsWith("HTTP/1.1 200")&&ok.contains("{\"local\":true}")&&!ok.toLowerCase().contains("access-control-allow-origin"),"actual trusted TLS API and no wildcard CORS");
   check(request("GET / HTTP/1.1\r\nHost: "+host+"\r\n\r\n").contains("Android-owned Web"),"Web assets served by same Android origin");
   check(request("GET /fleet.html?embedded=1 HTTP/1.1\r\nHost: "+host+"\r\n\r\n").contains("Fleet module"),"fleet route serves index module, never the Portal");
   for(String asset:new String[]{"/vendor/pdfjs/pdf.mjs","/vendor/pdfjs/standard_fonts/FoxitSans.pfb","/download/client.apk"})check(request("GET "+asset+" HTTP/1.1\r\nHost: "+host+"\r\n\r\n").contains("fixture private-free asset"),"local PDF modules/fonts and explicit APK download are served");
   check(request("GET /private.apk HTTP/1.1\r\nHost: "+host+"\r\n\r\n").startsWith("HTTP/1.1 404"),"only the explicit packaged Client APK path is public");
   check(request("GET /api/server/pulse HTTP/1.1\r\nHost: "+host+"\r\n\r\n").startsWith("HTTP/1.1 403"),"private server route cannot reach handler");
   for(String malformed:new String[]{"GET /api/status HTTP/1.1\r\nHost: evil.invalid\r\n\r\n","POST /api/status HTTP/1.1\r\nHost: "+host+"\r\nOrigin: https://evil.invalid\r\nContent-Length: 0\r\n\r\n","POST /api/status HTTP/1.1\r\nHost: "+host+"\r\nTransfer-Encoding: chunked\r\nContent-Length: 0\r\n\r\n","GET /api/status HTTP/1.1\r\nHost: "+host+"\r\nHost: "+host+"\r\n\r\n","GET /%2e%2e/private HTTP/1.1\r\nHost: "+host+"\r\n\r\n"})check(request(malformed).isEmpty(),"malformed/CSRF/smuggling/traversal fail closed");
   try(Socket raw=new Socket("127.0.0.1",port)){raw.setSoTimeout(15000);raw.getOutputStream().write(("GET /health HTTP/1.1\r\nHost: "+host+"\r\n\r\n").getBytes("UTF-8"));int first=raw.getInputStream().read();check(first<0||first!=72,"plaintext HTTP cannot produce a successful HTTP response");}
   ExecutorService clients=Executors.newFixedThreadPool(30);try{List<Future<String>> responses=new ArrayList<Future<String>>();for(int i=0;i<30;i++)responses.add(clients.submit(()->request("GET /api/status HTTP/1.1\r\nHost: "+host+"\r\n\r\n")));for(Future<String> response:responses)check(response.get().contains("{\"local\":true}"),"30 concurrent actual TLS connections");}finally{clients.shutdownNow();}
   check(requests.get()==31,"rejected requests never reach business code");keepAliveChecks();transportBenchmarks(args[0]);
  }finally{server.close();}
  KeyPair account=IndependentAcme.generate();final int[] posts={0};IndependentAcme acme=new IndependentAcme((url,method,body)->{if(method.equals("HEAD"))return new IndependentAcme.Result(200,"","fixture-nonce-1","");JSONObject jws=new JSONObject(body);String protectedValue=jws.getString("protected"),payload=jws.getString("payload");JSONObject header=new JSONObject(new String(java.util.Base64.getUrlDecoder().decode(protectedValue),"UTF-8"));check(header.getString("url").equals(url)&&header.getString("alg").equals("RS256")&&header.has("jwk")&&!header.has("kid"),"RFC8555 protected URL/alg/JWK");Signature verifier=Signature.getInstance("SHA256withRSA");verifier.initVerify(account.getPublic());verifier.update((protectedValue+"."+payload).getBytes("US-ASCII"));check(verifier.verify(java.util.Base64.getUrlDecoder().decode(jws.getString("signature"))),"real RSA JWS signature");posts[0]++;return posts[0]==1?new IndependentAcme.Result(400,"urn:ietf:params:acme:error:badNonce","fixture-nonce-2",""):new IndependentAcme.Result(201,"{}","fixture-nonce-3","https://acme-v02.api.letsencrypt.org/acme/acct/fixture");},account);
  java.lang.reflect.Field directory=IndependentAcme.class.getDeclaredField("directory");directory.setAccessible(true);directory.set(acme,new JSONObject().put("newNonce","https://acme-v02.api.letsencrypt.org/acme/new-nonce"));check(acme.signed("https://acme-v02.api.letsencrypt.org/acme/new-acct","{}",true).status==201&&posts[0]==2,"bounded badNonce retry uses new signed nonce");
  byte[] csr=IndependentAcme.csr(IndependentAcme.generate(),host);Files.write(Paths.get(args[0],"generated.csr"),csr);String duck=IndependentAcme.duckUrl(host,"fixture-token-1234567890-abc","validation",false);check(duck.startsWith("https://www.duckdns.org/update?")&&duck.contains("domains=fixture")&&duck.contains("&txt=validation"),"DuckDNS uses scoped HTTPS DNS-01 API");
  String expectedTxt="AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";String txtName="_acme-challenge."+host+".";String quotedTxt=new JSONObject().put("Status",0).put("Answer",new JSONArray().put(new JSONObject().put("name",txtName).put("type",16).put("data","\""+expectedTxt+"\""))).toString();String normalizedTxt=new JSONObject().put("Status",0).put("Answer",new JSONArray().put(new JSONObject().put("name",txtName).put("type",16).put("data",expectedTxt))).toString();check(IndependentDns.visibleAnswer(quotedTxt,host,expectedTxt),"quoted TXT record accepted");check(IndependentDns.visibleAnswer(normalizedTxt,host,expectedTxt),"normalized TXT record accepted");check(!IndependentDns.visibleAnswer(new JSONObject().put("Status",0).put("Answer",new JSONArray().put(new JSONObject().put("name",txtName).put("type",16).put("data",""))).toString(),host,expectedTxt),"empty TXT must never validate");
  check(!IndependentDns.visibleAnswer(new JSONObject().put("Status",0).put("Answer",new JSONArray().put(new JSONObject().put("name","_acme-challenge.other.duckdns.org.").put("type",16).put("data",expectedTxt))).toString(),host,expectedTxt),"wrong DNS owner must never validate");
  check(!IndependentDns.visibleAnswer(new JSONObject().put("Status",0).put("Answer",new JSONArray().put(new JSONObject().put("name",txtName).put("type",1).put("data",expectedTxt))).toString(),host,expectedTxt),"non-TXT DNS answer must never validate");
  boolean servfail=false;try{IndependentDns.visibleAnswer(new JSONObject().put("Status",2).toString(),host,expectedTxt);}catch(IndependentCertificate.Failure failure){servfail=failure.reason.equals("DNS_SERVFAIL");}check(servfail,"SERVFAIL must surface distinct safe diagnostic");
  boolean denied=false;try{IndependentAcme.caUrl("https://evil.invalid/redirect");}catch(Exception expected){denied=true;}check(denied,"ACME endpoint SSRF/redirect guard");
  JSONObject result=new JSONObject().put("passed",true).put("realTlsConnections",32).put("parallelClients",30).put("elapsedMs",(System.nanoTime()-started)/1000000).put("physicalAndroidTest",false).put("externalNovaTest",false).put("liveCertificateIssuance",false);Files.write(Paths.get(args[0],"results.json"),result.toString(2).getBytes("UTF-8"));System.out.println("PASS actual trusted TLS/SAN/key validation, TLS-only listener, same-origin/CSRF/Host/smuggling/traversal rejection, true TCP-peer provenance, 30 concurrent TLS clients, RSA DNS CSR and signed ACME badNonce retry. Encrypted offline TLS export/import, wrong password, wrong host, KDF downgrade and tamper rejection verified; live DDNS/CA issuance and physical Nova/Android tests remain pending.");
 }
}`);
const jar=path.resolve('vendor/json-java/json-20240303.jar');
const sources=['Context','SharedPreferences','IndependentConfig','SealedLocalState','IndependentNetworkTest'].map(n=>file(n+'.java')).concat([path.resolve('scripts/fixtures/android-sqlite/AcmeProtocolChecks.java')]).concat(['IndependentPolicy','IndependentHttps','IndependentHttpsWatchdog','IndependentApiUnavailable','IndependentApiWatchdog','IndependentWorkQueue','IndependentAcme','IndependentTls','IndependentDns','IndependentCertificate','IndependentCertificateTransfer'].map(n=>path.resolve('independent-android/src/gr/argyrismitsos/fleetserver',n+'.java')));
execFileSync('java',['-jar',path.resolve('.android-toolchain/usr/share/java/eclipse-jdt-core-3.32.0.jar'),'-proc:none','-source','8','-target','8','-nowarn','-encoding','UTF-8','-cp',jar,'-d',dir,...sources],{stdio:'inherit'});
execFileSync('java',['-Djavax.net.ssl.trustStore='+file('trust.p12'),'-Djavax.net.ssl.trustStorePassword='+password,'-cp',dir+path.delimiter+jar,'gr.argyrismitsos.fleetserver.IndependentNetworkTest',dir],{stdio:'inherit',timeout:180000});
const inspected=run('openssl',['req','-inform','DER','-in',file('generated.csr'),'-noout','-verify','-text']).toString();if(!inspected.includes('DNS:fixture.duckdns.org'))throw Error('CSR lacks exact SAN');console.log('PASS OpenSSL independently verifies generated PKCS#10 signature and DNS subjectAltName.');
