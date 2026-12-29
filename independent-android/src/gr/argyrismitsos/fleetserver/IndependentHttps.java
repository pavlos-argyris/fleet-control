package gr.argyrismitsos.fleetserver;
import org.json.*;import java.net.*;import java.io.*;import java.util.*;import java.util.concurrent.*;import javax.net.ssl.*;

/** TLS-only bounded HTTP/1.1 origin. No plaintext port, proxy trust or arbitrary file roots. */
public final class IndependentHttps implements AutoCloseable {
    public interface Handler {
        JSONObject api(JSONObject request)throws Exception;
        InputStream asset(String path)throws Exception;
        long revision();long await(long revision)throws Exception;
        default JSONObject health()throws Exception{return new JSONObject().put("readiness","unknown").put("observedAt",0).put("lastReadyAt",JSONObject.NULL);}
        default JSONObject routing()throws Exception{return null;}
        default JSONObject update()throws Exception{return null;}
        default String assetVersion()throws Exception{return "";}
        default boolean immutable(String path)throws Exception{return false;}
    }
    private final SSLServerSocket listener;private final Handler handler;private final String realm,host;
    private final ThreadPoolExecutor readers=new ThreadPoolExecutor(48,48,30,TimeUnit.SECONDS,new ArrayBlockingQueue<Runnable>(48));
    private static final ThreadLocal<Boolean> persistent=new ThreadLocal<Boolean>();
    private static final int API_LIMIT = 24, EVENT_LIMIT = 8;
    private final Semaphore apiSlots = new Semaphore(API_LIMIT), eventSlots = new Semaphore(EVENT_LIMIT);
    private final ConcurrentMap<Socket, Connection> sockets = new ConcurrentHashMap<>();
    private final java.util.concurrent.atomic.AtomicLong rejected = new java.util.concurrent.atomic.AtomicLong(),
            expired = new java.util.concurrent.atomic.AtomicLong(), apiErrors = new java.util.concurrent.atomic.AtomicLong();
    private volatile boolean closed;

    private static final class Connection {
        private long deadline;
        private boolean expired;

        Connection() { enter(5); } // Queue residence, before any TCP reader owns the connection.

        synchronized boolean beginHandshake() {
            if (!withinDeadline()) return false;
            enter(8);
            return true;
        }

        synchronized void enter(int seconds) {
            deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(seconds);
        }

        synchronized boolean withinDeadline() {
            return !expired && System.nanoTime() - deadline < 0;
        }

        synchronized boolean expire(long now) {
            if (expired || now - deadline < 0) return false;
            expired = true;
            return true;
        }

        OutputStream boundedOutput(OutputStream output) {
            return new FilterOutputStream(output) {
                @Override public void write(int value) throws IOException {
                    enter(30);
                    out.write(value);
                }
                @Override public void write(byte[] buffer, int start, int count) throws IOException {
                    enter(30);
                    out.write(buffer, start, count);
                }
                @Override public void flush() throws IOException {
                    enter(30);
                    out.flush();
                }
            };
        }
    }

    /** Socket deadlines never interrupt the API writer. */
    void reapExpiredConnections() {
        long now = System.nanoTime();
        for (Map.Entry<Socket, Connection> entry : sockets.entrySet()) {
            if (entry.getValue().expire(now)) {
                expired.incrementAndGet();
                closeSocket(entry.getKey());
            }
        }
        // A socket closed before its reader started must free its queue slot too.
        for (Runnable pending : readers.getQueue()) {
            Reader reader = (Reader) pending;
            if (reader.socket.isClosed() && readers.remove(reader)) sockets.remove(reader.socket);
        }
    }

    JSONObject connectionMetrics() throws Exception {
        return new JSONObject().put("sockets", sockets.size()).put("readers", readers.getActiveCount())
                .put("readerQueue", readers.getQueue().size()).put("apiActive", API_LIMIT - apiSlots.availablePermits())
                .put("sseActive", EVENT_LIMIT - eventSlots.availablePermits())
                .put("rejectedSockets", rejected.get()).put("expiredSockets", expired.get()).put("apiErrors", apiErrors.get());
    }

    private final class Reader implements Runnable {
        final SSLSocket socket;
        final Connection connection;
        Reader(SSLSocket socket, Connection connection) {
            this.socket = socket;
            this.connection = connection;
        }
        @Override public void run() {
            if (!closed && connection.beginHandshake()) {
                serve(socket, connection);
            } else {
                if (!closed && connection.expire(System.nanoTime())) expired.incrementAndGet();
                closeSocket(socket);
                sockets.remove(socket);
            }
        }
    }
    private volatile Thread acceptor;
    private final LinkedHashMap<String,StaticAsset> assets=new LinkedHashMap<String,StaticAsset>(16,0.75f,true);
    private long assetBytes;
    private static final long ASSET_CACHE_LIMIT=8L*1024*1024;
    private static final class StaticAsset {
        final byte[] bytes,gzip;final String hash;final long weight;
        StaticAsset(byte[] value,boolean text)throws Exception{
            bytes=value;StringBuilder digest=new StringBuilder();for(byte b:java.security.MessageDigest.getInstance("SHA-256").digest(value))digest.append(String.format(Locale.US,"%02x",b&255));hash=digest.toString();
            byte[] compressed=null;
            if(text&&value.length>=512){ByteArrayOutputStream output=new ByteArrayOutputStream();try(java.util.zip.GZIPOutputStream zip=new java.util.zip.GZIPOutputStream(output)){zip.write(value);}byte[] candidate=output.toByteArray();if(candidate.length<value.length*9L/10)compressed=candidate;}
            gzip=compressed;weight=value.length+(gzip==null?0:gzip.length);
        }
    }
    private StaticAsset asset(String path)throws Exception{
        String version=handler.assetVersion(),key=version+":"+path;
        if(!version.isEmpty())synchronized(assets){StaticAsset saved=assets.get(key);if(saved!=null)return saved;}
        ByteArrayOutputStream data=new ByteArrayOutputStream();try(InputStream input=handler.asset(path)){byte[] buffer=new byte[65536];int n;while((n=input.read(buffer))!=-1){if(data.size()+n>16*1024*1024)throw new IOException("Oversized asset");data.write(buffer,0,n);}}
        StaticAsset loaded=new StaticAsset(data.toByteArray(),path.matches(".*\\.(html|js|mjs|css|json|webmanifest|svg|map)$"));
        if(!version.isEmpty()&&loaded.weight<=ASSET_CACHE_LIMIT)synchronized(assets){StaticAsset saved=assets.get(key);if(saved!=null)return saved;while(assetBytes+loaded.weight>ASSET_CACHE_LIMIT&&!assets.isEmpty()){Iterator<StaticAsset> old=assets.values().iterator();assetBytes-=old.next().weight;old.remove();}assets.put(key,loaded);assetBytes+=loaded.weight;}
        return loaded;
    }
    static boolean acceptsGzip(String value){
        if(value==null)return false;Double gzip=null,wildcard=null;
        for(String part:value.split(",")){String[] fields=part.trim().toLowerCase(Locale.US).split(";");double quality=1;for(int i=1;i<fields.length;i++){String field=fields[i].trim();if(field.startsWith("q="))try{quality=Double.parseDouble(field.substring(2));if(Double.isNaN(quality)||quality<0||quality>1)quality=0;}catch(NumberFormatException invalid){quality=0;}}
            if(fields[0].trim().equals("gzip"))gzip=quality;else if(fields[0].trim().equals("*"))wildcard=quality;}
        return gzip!=null?gzip>0:wildcard!=null&&wildcard>0;
    }
    private static boolean matches(String supplied,String etag){if(supplied==null)return false;for(String value:supplied.split(",")){value=value.trim();if(value.startsWith("W/"))value=value.substring(2);if(value.equals("*")||value.equals(etag))return true;}return false;}
    public IndependentHttps(SSLContext tls,InetAddress bind,int port,String realm,Handler handler)throws Exception{
        this.realm=IndependentPolicy.origin(realm);host=new URI(realm).getHost();this.handler=handler;
        readers.allowCoreThreadTimeOut(true);
        SSLServerSocket socket = (SSLServerSocket) tls.getServerSocketFactory().createServerSocket();
        try {
            socket.setReuseAddress(true);
            List<String> versions = new ArrayList<String>();
            for (String protocol : socket.getSupportedProtocols()) {
                if (protocol.equals("TLSv1.2") || protocol.equals("TLSv1.3")) versions.add(protocol);
            }
            socket.setEnabledProtocols(versions.toArray(new String[0]));
            socket.bind(new InetSocketAddress(bind, port), 48);
            listener = socket;
        } catch (Exception setupFailed) {
            closeSocket(socket);
            throw setupFailed;
        }
    }
    int port(){return listener.getLocalPort();}
    boolean online() {
        Thread thread = acceptor;
        return !closed && listener.isBound() && !listener.isClosed() && thread != null && thread.isAlive();
    }

    String bindAddress() { return listener.getInetAddress().getHostAddress(); }

    public synchronized void start() {
        if (closed || acceptor != null) throw new IllegalStateException("Origin already started or closed");
        acceptor = new Thread(this::accept, "fleet-independent-https");
        acceptor.setDaemon(true);
        acceptor.start();
    }

    private void accept() {
        while (!closed) {
            final SSLSocket socket;
            try {
                socket = (SSLSocket) listener.accept();
            } catch (IOException unavailable) {
                // End the accept loop. The service will recreate the listener
                // on its next health check, including after an unexpected failure.
                return;
            }
            synchronized (sockets) {
                if (!closed) {
                    Connection connection = new Connection();
                    sockets.put(socket, connection);
                    try {
                        readers.execute(new Reader(socket, connection));
                        continue;
                    } catch (RejectedExecutionException saturated) {
                        rejected.incrementAndGet();
                        sockets.remove(socket);
                    }
                }
            }
            closeSocket(socket);
        }
    }

    private static void closeSocket(Closeable socket) {
        try { socket.close(); }
        catch (IOException ignored) { }
    }
    static String line(InputStream input,int maximum)throws Exception{ByteArrayOutputStream bytes=new ByteArrayOutputStream();for(;;){int b=input.read();if(b<0)throw new EOFException();if(b==10){byte[] raw=bytes.toByteArray();if(raw.length==0||raw[raw.length-1]!=13)throw new IOException("Invalid HTTP line");return new String(raw,0,raw.length-1,"ISO-8859-1");}if(b==0||bytes.size()>=maximum)throw new IOException("Oversized HTTP line");bytes.write(b);}}
    private void serve(SSLSocket socket, Connection budget){
        try(SSLSocket connection=socket){connection.setSoTimeout(8000);connection.startHandshake();InputStream input=new BufferedInputStream(connection.getInputStream());OutputStream output=new BufferedOutputStream(budget.boundedOutput(connection.getOutputStream()));long until=System.nanoTime()+TimeUnit.SECONDS.toNanos(60);
            for(int count=0;count<32&&!closed;count++){
                persistent.set(false);connection.setSoTimeout(count==0?10000:3000);
                budget.enter(count == 0 ? 15 : 3);
                serveOne(connection,budget,input,output,count<31&&System.nanoTime()<until);
                if(!Boolean.TRUE.equals(persistent.get()))break;
            }
        }catch(Exception rejected){/* Bounded fail-closed connection. Never emit request values or credentials. */}finally{persistent.remove();sockets.remove(socket);}
    }
    private void serveOne(SSLSocket socket,Connection budget,InputStream input,OutputStream output,boolean mayReuse)throws Exception{
            String[] start=line(input,8192).split(" ",-1);if(start.length!=3||!start[2].equals("HTTP/1.1")||!Arrays.asList("GET","HEAD","POST","PUT","PATCH","DELETE","OPTIONS").contains(start[0])||!start[1].startsWith("/")||start[1].startsWith("//"))throw new IOException("Invalid request line");
            budget.enter(15); // Absolute header/body deadline, including incremental reads.
            socket.setSoTimeout(10000);
            Map<String,String> headers=new HashMap<String,String>();int total=0;for(int count=0;;count++){String row=line(input,8192);if(!budget.withinDeadline())throw new SocketTimeoutException();total+=row.length();if(row.isEmpty())break;if(count>=64||total>32768)throw new IOException("Oversized headers");int colon=row.indexOf(':');if(colon<1)throw new IOException("Invalid header");String name=row.substring(0,colon).toLowerCase(Locale.US);if(!name.matches("[a-z0-9!#$%&'*+.^_`|~-]+")||headers.containsKey(name))throw new IOException("Duplicate/invalid header");String value=row.substring(colon+1).trim();if(value.indexOf('\r')>=0||value.indexOf('\n')>=0)throw new IOException("Invalid header value");headers.put(name,value);}
            if(!host.equalsIgnoreCase(headers.get("host"))&&!(host+":443").equalsIgnoreCase(headers.get("host")))throw new IOException("Wrong Host");
            // Only this public, credential-free discovery document permits cross-origin reads.
            // Business APIs retain the original same-origin/CSRF checks below.
            if(start[0].equals("GET")&&start[1].equals("/fleet-mode.json")){
                JSONObject routing=handler.routing();if(routing==null){respond(output,error(404,"Δεν βρέθηκε."),false);return;}
                byte[] publicDocument=routing.toString().getBytes("UTF-8");head(output,200,publicDocument.length,new JSONObject().put("Content-Type","application/json"),true);output.write(publicDocument);output.flush();return;
            }
            IndependentPolicy.headers(start[0],headers,realm);if(headers.containsKey("transfer-encoding")||headers.containsKey("expect"))throw new IOException("Unsupported body encoding");
            String length=headers.get("content-length");if(length!=null&&!length.matches("[0-9]{1,8}"))throw new IOException("Invalid body length");int size=length==null?0:Integer.parseInt(length);if(size>2*1024*1024)throw new IOException("Oversized body");byte[] body=new byte[size];for(int at=0;at<size;){int n=input.read(body,at,size-at);if(n<0)throw new EOFException();at+=n;}
            URI uri=new URI(realm+start[1]);if(!realm.equals("https://"+uri.getRawAuthority())||uri.getRawFragment()!=null)throw new IOException("Invalid target");String path=uri.getPath();
            if (!budget.withinDeadline()) throw new SocketTimeoutException();
            if (closed) {
                respond(output, busy(!Arrays.asList("GET","HEAD","OPTIONS").contains(start[0])), false);
                return;
            }
            // Reuse only fully consumed, validated reads. Every next request is
            // parsed and authorized independently; writes and unframed streams close.
            persistent.set(mayReuse&&Arrays.asList("GET","HEAD").contains(start[0])&&!Arrays.asList(headers.getOrDefault("connection","").toLowerCase(Locale.US).split("\\s*,\\s*")).contains("close"));
            if(path.equals("/health")&&start[0].equals("GET")){
                JSONObject state = handler.health().put("server", "independent").put("online", true);
                respond(output,new JSONObject().put("status",200).put("body",state.toString()),false);return;
            }
            if(path.equals("/api/client-update")&&start[0].equals("GET")){
                if(!apiSlots.tryAcquire()){respond(output,busy(false),false);return;}
                budget.enter(70);
                JSONObject update;
                try { update=handler.update(); }
                catch(Exception unavailable){respond(output,apiFailure(unavailable,false),false);return;}
                finally { apiSlots.release(); }
                if(update!=null){respond(output,new JSONObject().put("status",200).put("body",update.toString()),false);return;}
            }
            if(path.startsWith("/api/")){
                if(!IndependentPolicy.api(path)&&!path.equals("/api/sync")||path.equals("/api/sync")&&!start[0].equals("GET")){respond(output,error(403,"Η διαδρομή δεν είναι διαθέσιμη από το δίκτυο."),false);return;}
                Map<String,String> accepted=IndependentPolicy.safeHeaders(headers);accepted.put("CF-Connecting-IP",socket.getInetAddress().getHostAddress());
                JSONObject request=new JSONObject().put("url",realm+start[1]).put("method",start[0]).put("headers",new JSONObject(accepted)).put("independentPeer",socket.getInetAddress().getHostAddress()).put("independentExternal",IndependentPolicy.publicPeer(socket.getInetAddress()));
                if(size>0){String value=new String(body,"UTF-8");if(headers.getOrDefault("content-type","").equals("application/vnd.fleet-form+json")){request.put("form",new JSONObject(value).getJSONObject("form"));request.getJSONObject("headers").put("content-type","multipart/form-data");}else request.put("body",value);}
                if(path.equals("/api/independent/events")&&start[0].equals("GET")){persistent.set(false);if(!eventSlots.tryAcquire()){respond(output,busy(false),false);return;}try{events(output,budget,request);}finally{eventSlots.release();}return;}
                respond(output,api(request,budget),start[0].equals("HEAD"));return;
            }
            if(!Arrays.asList("GET","HEAD").contains(start[0])){respond(output,error(405,"Μη επιτρεπτή μέθοδος."),false);return;}
            String decoded=URLDecoder.decode(uri.getRawPath(),"UTF-8");if(decoded.contains("..")||decoded.contains("\\")||decoded.contains("\0")||!decoded.matches("/[A-Za-z0-9_./@+-]*"))throw new IOException("Invalid static path");String asset=decoded.equals("/")||decoded.equals("/index.html")?"portal.html":decoded.substring(1);if(asset.equals("fleet.html"))asset="index.html";
            if(!asset.equals("download/client.apk")&&!asset.matches("[A-Za-z0-9_./@+-]+\\.(html|js|mjs|css|json|webmanifest|svg|png|jpg|jpeg|ico|woff|woff2|ttf|map|bcmap|pfb|wasm)")){respond(output,error(404,"Δεν βρέθηκε."),false);return;}
            try{
                if(asset.equals("download/client.apk")){try(InputStream staticInput=handler.asset(asset)){head(output,200,-1,new JSONObject().put("Content-Type",mime(asset)));if(!start[0].equals("HEAD")){byte[] chunk=new byte[65536];int read;while((read=staticInput.read(chunk))!=-1)output.write(chunk,0,read);}output.flush();}return;}
                StaticAsset value=asset(asset);boolean compressed=value.gzip!=null&&acceptsGzip(headers.get("accept-encoding"));byte[] bytes=compressed?value.gzip:value.bytes;
                String etag="\""+value.hash+(compressed?"-gzip":"-identity")+"\"";
                JSONObject metadata=new JSONObject().put("Content-Type",mime(asset)).put("ETag",etag).put("Vary","Accept-Encoding").put("Cache-Control",handler.immutable(asset)?"public, max-age=31536000, immutable":"public, no-cache");if(compressed)metadata.put("Content-Encoding","gzip");
                if(matches(headers.get("if-none-match"),etag)){publicHead(output,304,0,metadata);output.flush();return;}
                publicHead(output,200,bytes.length,metadata);if(!start[0].equals("HEAD"))output.write(bytes);output.flush();
            }catch(FileNotFoundException missing){respond(output,error(404,"Δεν βρέθηκε."),false);}
    }
    private JSONObject busy(boolean mutation) throws Exception {
        apiErrors.incrementAndGet();
        return new IndependentApiUnavailable(IndependentApiUnavailable.Reason.BUSY, false).response(mutation);
    }

    private JSONObject apiFailure(Exception unavailable, boolean mutation) throws Exception {
        apiErrors.incrementAndGet();
        if (unavailable instanceof IndependentApiUnavailable) {
            return ((IndependentApiUnavailable) unavailable).response(mutation);
        }
        return new IndependentApiUnavailable(IndependentApiUnavailable.Reason.FAILED, true).response(mutation);
    }

    private JSONObject api(JSONObject request, Connection budget) throws Exception {
        String method = request.getString("method");
        boolean mutation = !method.equals("GET") && !method.equals("HEAD") && !method.equals("OPTIONS");
        if (!apiSlots.tryAcquire()) return busy(mutation);
        budget.enter(70);
        try { return handler.api(request); }
        catch (Exception unavailable) { return apiFailure(unavailable, mutation); }
        finally { apiSlots.release(); }
    }

    private void events(OutputStream out,Connection budget,JSONObject request)throws Exception{
        JSONObject auth=new JSONObject(request.toString()).put("url",realm+"/api/auth/me");JSONObject response=api(auth,budget);if(response.getInt("status")!=200){respond(out,response,false);return;}
        head(out,200,-1,new JSONObject().put("Content-Type","text/event-stream").put("Cache-Control","private, no-store"));out.write("event: ready\ndata: {}\n\n".getBytes("UTF-8"));out.flush();long revision=handler.revision();long until=System.currentTimeMillis()+300000;
        while(!closed&&System.currentTimeMillis()<until){budget.enter(30);long next=handler.await(revision);if(api(auth,budget).getInt("status")!=200)return;if(next!=revision){revision=next;out.write(("event: changed\ndata: {\"scopes\":[\"fleet\",\"invoices\",\"workforce\",\"schedule\",\"payroll\",\"stores\",\"cash\",\"status\"]}\n\n").getBytes("UTF-8"));}else out.write(": heartbeat\n\n".getBytes("UTF-8"));out.flush();}
    }
    static JSONObject error(int status,String message)throws Exception{return new JSONObject().put("status",status).put("headers",new JSONObject().put("Content-Type","application/json")).put("body",new JSONObject().put("error",message).toString());}
    private static void head(OutputStream output,int status,long length,JSONObject supplied)throws Exception{head(output,status,length,supplied,false);}
    private static void head(OutputStream output,int status,long length,JSONObject supplied,boolean discovery)throws Exception{
        head(output,status,length,supplied,discovery,false);
    }
    private static void publicHead(OutputStream output,int status,long length,JSONObject supplied)throws Exception{head(output,status,length,supplied,false,true);}
    private static void head(OutputStream output,int status,long length,JSONObject supplied,boolean discovery,boolean publicAsset)throws Exception{
        // Public cache/encoding headers can only originate in the static asset
        // encoder above. Business/private responses cannot opt into this cache.
        if(!publicAsset){supplied=new JSONObject(supplied.toString());List<String> discard=new ArrayList<String>();Iterator<String> names=supplied.keys();while(names.hasNext()){String name=names.next();if(name.equalsIgnoreCase("cache-control")||name.equalsIgnoreCase("content-encoding"))discard.add(name);}for(String name:discard)supplied.remove(name);supplied.put("Cache-Control","private, no-store");}
        boolean reuse=length>=0&&Boolean.TRUE.equals(persistent.get());if(!reuse)persistent.set(false);
        StringBuilder headers=new StringBuilder("HTTP/1.1 "+status+" Response\r\nConnection: "+(reuse?"keep-alive\r\nKeep-Alive: timeout=3, max=32":"close")+"\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nStrict-Transport-Security: max-age=31536000\r\nContent-Security-Policy: default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'self' blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'\r\n");
        if(!supplied.has("Cache-Control")&&!supplied.has("cache-control"))headers.append("Cache-Control: private, no-store\r\n");
        if(discovery)headers.append("Access-Control-Allow-Origin: *\r\n");
        if(length>=0)headers.append("Content-Length: ").append(length).append("\r\n");
        for(String name:new String[]{"content-type","content-disposition","set-cookie","x-fleet-replayed","x-fleet-instance","x-fleet-direct-stale","cache-control","etag","vary","content-encoding","server-timing"}){Iterator<String> names=supplied.keys();while(names.hasNext()){String key=names.next();String value=supplied.optString(key);if(key.equalsIgnoreCase(name)&&value.indexOf('\r')<0&&value.indexOf('\n')<0)headers.append(name).append(": ").append(value).append("\r\n");}}
        if(!supplied.has("content-type")&&!supplied.has("Content-Type"))headers.append("Content-Type: application/json\r\n");headers.append("\r\n");output.write(headers.toString().getBytes("ISO-8859-1"));
    }
    private static void respond(OutputStream output,JSONObject response,boolean headOnly)throws Exception{
        if(response.has("localFile")){File file=new File(response.getString("localFile"));try{head(output,response.getInt("status"),file.length(),response.optJSONObject("headers")==null?new JSONObject():response.getJSONObject("headers"));if(!headOnly)try(InputStream input=new FileInputStream(file)){byte[] bytes=new byte[65536];int n;while((n=input.read(bytes))!=-1)output.write(bytes,0,n);}output.flush();}finally{file.delete();}return;}
        byte[] body=response.optString("body","").getBytes("UTF-8");head(output,response.getInt("status"),body.length,response.optJSONObject("headers")==null?new JSONObject():response.getJSONObject("headers"));if(!headOnly)output.write(body);output.flush();
    }
    private static String mime(String file){if(file.endsWith(".html"))return"text/html; charset=utf-8";if(file.endsWith(".js")||file.endsWith(".mjs"))return"application/javascript; charset=utf-8";if(file.endsWith(".css"))return"text/css; charset=utf-8";if(file.endsWith(".svg"))return"image/svg+xml";if(file.endsWith(".png"))return"image/png";if(file.endsWith(".json")||file.endsWith(".webmanifest"))return"application/json";if(file.endsWith(".woff2"))return"font/woff2";if(file.endsWith(".wasm"))return"application/wasm";if(file.equals("download/client.apk"))return"application/vnd.android.package-archive";return"application/octet-stream";}
    /** Stop intake and let submitted operations finish with their original runtime and response socket. */
    synchronized void retire() throws IOException {
        if (closed) return;
        closed = true;
        try {
            listener.close();
        } finally {
            synchronized (sockets) {
                readers.shutdown();
            }
        }

        // Closing the server socket wakes accept(), but some providers release
        // the listening file descriptor only once that native call returns.
        Thread thread = acceptor;
        if (thread != null) {
            try {
                thread.join(1000);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new InterruptedIOException("Interrupted while retiring HTTPS acceptor");
            }
            if (thread.isAlive()) throw new IOException("HTTPS acceptor did not retire before rebind");
        }
    }

    boolean drained() {
        Thread thread = acceptor;
        return (thread == null || !thread.isAlive()) && readers.isTerminated() && sockets.isEmpty();
    }

    @Override public void close() throws IOException {
        try {
            retire();
        } finally {
            for (Socket socket : sockets.keySet()) closeSocket(socket);
        }
    }
}
