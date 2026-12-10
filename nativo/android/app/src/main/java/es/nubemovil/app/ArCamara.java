package es.nubemovil.app;

import android.app.Activity;
import android.content.Context;
import android.graphics.Bitmap;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.media.Image;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.GLSurfaceView;
import android.util.Base64;
import android.util.Log;
import android.view.Surface;
import com.google.ar.core.Anchor;
import com.google.ar.core.Camera;
import com.google.ar.core.CameraConfig;
import com.google.ar.core.CameraConfigFilter;
import com.google.ar.core.CameraIntrinsics;
import com.google.ar.core.Config;
import com.google.ar.core.Coordinates2d;
import com.google.ar.core.Frame;
import com.google.ar.core.Pose;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingFailureReason;
import com.google.ar.core.TrackingState;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

/**
 * Sesión ARCore con la imagen de la cámara pintada detrás de la WebView (que se vuelve transparente).
 * Da la posición del móvil respecto a un ancla en el centro de la parcela y hace las fotos con la
 * imagen de la propia sesión (ARCore tiene la cámara, así que la web no puede abrirla a la vez).
 */
public class ArCamara implements GLSurfaceView.Renderer {
    private static final String TAG = "NubeAR";

    /** Resultado asíncrono para el plugin. */
    public interface Respuesta { void ok(com.getcapacitor.JSObject r); void error(String msg); }

    final Session session;
    final GLSurfaceView vista;
    private final Activity act;
    private final ExecutorService hilo = Executors.newSingleThreadExecutor();
    private final int orientacionSensor;

    // GL
    private int tex = -1, prog, aPos, aTex;
    private final FloatBuffer quad = buf(new float[] { -1, -1, 1, -1, -1, 1, 1, 1 });
    private final FloatBuffer uvs = buf(new float[8]);

    // estado compartido con el hilo de la interfaz
    private final Object lock = new Object();
    private Pose camPose, camPoseDisp;
    private TrackingState track = TrackingState.PAUSED;
    private TrackingFailureReason motivo = TrackingFailureReason.NONE;
    private Anchor centro;
    private Respuesta pedirCentro, pedirFoto, pedirGris;
    private int girarImagen = 90; // grados en sentido horario para pasar la imagen de la cámara a la orientación de la pantalla
    private int imgW, imgH;

    ArCamara(Activity act, Session session) {
        this.act = act;
        this.session = session;
        int ori = 90;
        try {
            CameraManager cm = (CameraManager) act.getSystemService(Context.CAMERA_SERVICE);
            Integer o = cm.getCameraCharacteristics(session.getCameraConfig().getCameraId()).get(CameraCharacteristics.SENSOR_ORIENTATION);
            if (o != null) ori = o;
        } catch (Exception e) { Log.w(TAG, "orientación del sensor", e); }
        orientacionSensor = ori;
        vista = new GLSurfaceView(act);
        vista.setPreserveEGLContextOnPause(true);
        vista.setEGLContextClientVersion(2);
        vista.setEGLConfigChooser(8, 8, 8, 8, 16, 0);
        vista.setRenderer(this);
        vista.setRenderMode(GLSurfaceView.RENDERMODE_CONTINUOUSLY);
    }

    /** Crea y configura la sesión: enfoque automático y la mayor resolución de imagen que ofrezca ARCore. */
    static Session crearSesion(Activity act) throws Exception {
        Session s = new Session(act);
        CameraConfigFilter f = new CameraConfigFilter(s);
        f.setFacingDirection(CameraConfig.FacingDirection.BACK);
        List<CameraConfig> cs = s.getSupportedCameraConfigs(f);
        CameraConfig mejor = null;
        for (CameraConfig c : cs) {
            if (mejor == null || (long) c.getImageSize().getWidth() * c.getImageSize().getHeight() > (long) mejor.getImageSize().getWidth() * mejor.getImageSize().getHeight()) mejor = c;
        }
        if (mejor != null) s.setCameraConfig(mejor);
        Config cfg = new Config(s);
        cfg.setFocusMode(Config.FocusMode.AUTO);
        cfg.setUpdateMode(Config.UpdateMode.LATEST_CAMERA_IMAGE);
        cfg.setPlaneFindingMode(Config.PlaneFindingMode.DISABLED);
        cfg.setLightEstimationMode(Config.LightEstimationMode.DISABLED);
        s.configure(cfg);
        return s;
    }

    String resolucion() {
        try { return session.getCameraConfig().getImageSize().getWidth() + "x" + session.getCameraConfig().getImageSize().getHeight(); }
        catch (Exception e) { return "?"; }
    }

    void cerrar() {
        synchronized (lock) {
            if (centro != null) { centro.detach(); centro = null; }
            if (pedirCentro != null) { pedirCentro.error("Cámara AR cerrada"); pedirCentro = null; }
            if (pedirFoto != null) { pedirFoto.error("Cámara AR cerrada"); pedirFoto = null; }
            if (pedirGris != null) { pedirGris.error("Cámara AR cerrada"); pedirGris = null; }
        }
        hilo.shutdown();
    }

    // ---------- peticiones desde el plugin ----------

    void marcarCentro(Respuesta r) { synchronized (lock) { if (pedirCentro != null) pedirCentro.error("Sustituida"); pedirCentro = r; } }
    void foto(Respuesta r) { synchronized (lock) { if (pedirFoto != null) pedirFoto.error("Sustituida"); pedirFoto = r; } }
    void gris(Respuesta r) { synchronized (lock) { if (pedirGris != null) pedirGris.error("Sustituida"); pedirGris = r; } }

    /** Estado actual: seguimiento y posición respecto al centro (metros, ejes del mundo ARCore: Y arriba). */
    com.getcapacitor.JSObject estado() {
        com.getcapacitor.JSObject o = new com.getcapacitor.JSObject();
        synchronized (lock) {
            o.put("track", track.name());
            o.put("motivo", motivo.name());
            o.put("res", resolucion());
            boolean hayCentro = centro != null && centro.getTrackingState() != TrackingState.STOPPED;
            o.put("centro", hayCentro);
            if (camPoseDisp != null && track == TrackingState.TRACKING) {
                Pose rel = hayCentro ? centro.getPose().inverse().compose(camPoseDisp) : camPoseDisp;
                ponerPose(o, rel);
            }
        }
        return o;
    }

    /** Posición (dx,dy,dz), dirección de la vista (fx,fy,fz), "arriba" en ejes de cámara de la app y cuaternión. */
    private static void ponerPose(com.getcapacitor.JSObject o, Pose rel) {
        o.put("dx", rel.tx()); o.put("dy", rel.ty()); o.put("dz", rel.tz());
        float[] z = rel.getZAxis();
        o.put("fx", -z[0]); o.put("fy", -z[1]); o.put("fz", -z[2]);
        float[] up = rel.inverse().rotateVector(new float[] { 0, 1, 0 }); // en ejes de cámara: X dcha., Y arriba, Z atrás
        com.getcapacitor.JSArray g = new com.getcapacitor.JSArray();
        g.put((Object) Double.valueOf(up[0])); g.put((Object) Double.valueOf(-up[1])); g.put((Object) Double.valueOf(-up[2])); // app: x dcha., y abajo, z delante
        o.put("gravedad", g);
        com.getcapacitor.JSArray q = new com.getcapacitor.JSArray();
        q.put((Object) Double.valueOf(rel.qx())); q.put((Object) Double.valueOf(rel.qy())); q.put((Object) Double.valueOf(rel.qz())); q.put((Object) Double.valueOf(rel.qw()));
        o.put("q", q);
    }

    // ---------- GL ----------

    @Override
    public void onSurfaceCreated(GL10 gl, EGLConfig config) {
        GLES20.glClearColor(0f, 0f, 0f, 1f);
        int[] t = new int[1];
        GLES20.glGenTextures(1, t, 0);
        tex = t[0];
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        String vs = "attribute vec4 a_Position; attribute vec2 a_TexCoord; varying vec2 v_TexCoord;"
            + "void main() { gl_Position = a_Position; v_TexCoord = a_TexCoord; }";
        String fs = "#extension GL_OES_EGL_image_external : require\n precision mediump float; varying vec2 v_TexCoord;"
            + " uniform samplerExternalOES sTexture; void main() { gl_FragColor = texture2D(sTexture, v_TexCoord); }";
        prog = GLES20.glCreateProgram();
        GLES20.glAttachShader(prog, shader(GLES20.GL_VERTEX_SHADER, vs));
        GLES20.glAttachShader(prog, shader(GLES20.GL_FRAGMENT_SHADER, fs));
        GLES20.glLinkProgram(prog);
        aPos = GLES20.glGetAttribLocation(prog, "a_Position");
        aTex = GLES20.glGetAttribLocation(prog, "a_TexCoord");
        session.setCameraTextureName(tex);
    }

    @Override
    public void onSurfaceChanged(GL10 gl, int w, int h) {
        GLES20.glViewport(0, 0, w, h);
        int rot = act.getWindowManager().getDefaultDisplay().getRotation();
        session.setDisplayGeometry(rot, w, h);
        int disp = rot == Surface.ROTATION_90 ? 90 : rot == Surface.ROTATION_180 ? 180 : rot == Surface.ROTATION_270 ? 270 : 0;
        girarImagen = (orientacionSensor - disp + 360) % 360;
    }

    @Override
    public void onDrawFrame(GL10 gl) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT | GLES20.GL_DEPTH_BUFFER_BIT);
        Frame frame;
        try { frame = session.update(); }
        catch (Exception e) { return; } // sesión en pausa o cámara no disponible todavía
        if (frame.hasDisplayGeometryChanged()) {
            quad.position(0); uvs.position(0);
            frame.transformCoordinates2d(Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, quad, Coordinates2d.TEXTURE_NORMALIZED, uvs);
        }
        if (frame.getTimestamp() != 0) dibujarFondo();

        Camera cam = frame.getCamera();
        Respuesta rc = null, rf = null, rg = null;
        synchronized (lock) {
            track = cam.getTrackingState();
            motivo = cam.getTrackingFailureReason();
            camPose = cam.getPose();
            camPoseDisp = cam.getDisplayOrientedPose();
            if (pedirCentro != null) { rc = pedirCentro; pedirCentro = null; }
            if (pedirFoto != null) { rf = pedirFoto; pedirFoto = null; }
            if (pedirGris != null) { rg = pedirGris; pedirGris = null; }
        }
        if (rc != null) hacerCentro(rc);
        if (rf != null || rg != null) capturar(frame, cam, rf, rg);
    }

    private void hacerCentro(Respuesta r) {
        if (track != TrackingState.TRACKING) { r.error("El seguimiento aún no está listo: mueve un poco el móvil apuntando a zonas con textura."); return; }
        try {
            Anchor nuevo = session.createAnchor(Pose.makeTranslation(camPose.tx(), camPose.ty(), camPose.tz()));
            synchronized (lock) { if (centro != null) centro.detach(); centro = nuevo; }
            r.ok(new com.getcapacitor.JSObject());
        } catch (Exception e) { r.error("No se pudo marcar el centro: " + e.getMessage()); }
    }

    /** Copia la imagen de la cámara (YUV) y la convierte en otro hilo para no frenar el dibujo. */
    private void capturar(Frame frame, Camera cam, Respuesta rf, Respuesta rg) {
        Image img;
        try { img = frame.acquireCameraImage(); }
        catch (Exception e) {
            // aún no hay imagen: se reintenta en el siguiente fotograma
            synchronized (lock) { if (rf != null && pedirFoto == null) pedirFoto = rf; if (rg != null && pedirGris == null) pedirGris = rg; }
            return;
        }
        final int W = img.getWidth(), H = img.getHeight(), rot = girarImagen;
        final Yuv yuv;
        try { yuv = new Yuv(img, rf != null); } finally { img.close(); }
        CameraIntrinsics in = cam.getImageIntrinsics();
        final float[] fl = in.getFocalLength(), pp = in.getPrincipalPoint();
        final int[] dim = in.getImageDimensions();
        // las intrínsecas vienen para la imagen de CPU; se escalan por si acaso no coinciden las dimensiones
        final double sx = dim[0] > 0 ? W / (double) dim[0] : 1, sy = dim[1] > 0 ? H / (double) dim[1] : 1;
        final double fx = fl[0] * sx, fy = fl[1] * sy, cx = pp[0] * sx, cy = pp[1] * sy;
        final com.getcapacitor.JSObject pose = new com.getcapacitor.JSObject();
        final TrackingState tr = track;
        synchronized (lock) {
            boolean hayCentro = centro != null && centro.getTrackingState() != TrackingState.STOPPED;
            Pose rel = hayCentro ? centro.getPose().inverse().compose(camPoseDisp) : camPoseDisp;
            ponerPose(pose, rel);
            pose.put("centro", hayCentro);
        }
        imgW = W; imgH = H;
        hilo.execute(() -> {
            if (rf != null) {
                try { rf.ok(fotoJpeg(yuv, W, H, rot, fx, fy, cx, cy, pose, tr)); }
                catch (Throwable e) { rf.error("No se pudo hacer la foto: " + e.getMessage()); }
            }
            if (rg != null) {
                try { rg.ok(recorteGris(yuv, W, H, rot, (fx + fy) / 2)); }
                catch (Throwable e) { rg.error(e.getMessage()); }
            }
        });
    }

    private static com.getcapacitor.JSObject fotoJpeg(Yuv yuv, int W, int H, int rot, double fx, double fy, double cx, double cy,
                                                       com.getcapacitor.JSObject pose, TrackingState tr) {
        boolean swap = rot == 90 || rot == 270;
        int dW = swap ? H : W, dH = swap ? W : H;
        int[] px = new int[W * H];
        for (int y = 0; y < H; y++) {
            int yr = y * yuv.ys, cr = (y >> 1) * yuv.cs;
            for (int x = 0; x < W; x++) {
                int Y = yuv.y[yr + x] & 0xff;
                int ci = cr + (x >> 1) * yuv.cps;
                int U = (yuv.u[ci] & 0xff) - 128, V = (yuv.v[ci] & 0xff) - 128;
                int r = Y + ((91881 * V) >> 16), g = Y - ((22554 * U + 46802 * V) >> 16), b = Y + ((116130 * U) >> 16);
                r = r < 0 ? 0 : (r > 255 ? 255 : r); g = g < 0 ? 0 : (g > 255 ? 255 : g); b = b < 0 ? 0 : (b > 255 ? 255 : b);
                int d;
                if (rot == 90) d = x * H + (H - 1 - y);
                else if (rot == 180) d = (H - 1 - y) * W + (W - 1 - x);
                else if (rot == 270) d = (W - 1 - x) * H + y;
                else d = y * W + x;
                px[d] = 0xff000000 | (r << 16) | (g << 8) | b;
            }
        }
        Bitmap bmp = Bitmap.createBitmap(px, dW, dH, Bitmap.Config.ARGB_8888);
        ByteArrayOutputStream os = new ByteArrayOutputStream(1 << 20);
        bmp.compress(Bitmap.CompressFormat.JPEG, 93, os);
        bmp.recycle();
        double rfx = swap ? fy : fx, rfy = swap ? fx : fy, rcx, rcy;
        if (rot == 90) { rcx = H - cy; rcy = cx; }
        else if (rot == 180) { rcx = W - cx; rcy = H - cy; }
        else if (rot == 270) { rcx = cy; rcy = W - cx; }
        else { rcx = cx; rcy = cy; }
        com.getcapacitor.JSObject r = new com.getcapacitor.JSObject();
        r.put("b64", Base64.encodeToString(os.toByteArray(), Base64.NO_WRAP));
        r.put("w", dW); r.put("h", dH);
        r.put("fx", rfx); r.put("fy", rfy); r.put("cx", rcx); r.put("cy", rcy);
        r.put("f35", Math.round((rfx + rfy) / 2 * 43.2666 / Math.hypot(dW, dH) * 100) / 100.0);
        r.put("pose", pose);
        r.put("track", tr.name());
        return r;
    }

    /** Recorte central en gris (hasta 720×960, ya girado) para buscar el marcador del jalón si se pierde el seguimiento. */
    private static com.getcapacitor.JSObject recorteGris(Yuv yuv, int W, int H, int rot, double fpx) {
        boolean swap = rot == 90 || rot == 270;
        int dW = swap ? H : W, dH = swap ? W : H;
        int cw = Math.min(dW, 720), ch = Math.min(dH, 960), ox = (dW - cw) / 2, oy = (dH - ch) / 2;
        byte[] g = new byte[cw * ch];
        for (int v = 0; v < ch; v++) {
            for (int u = 0; u < cw; u++) {
                int X = ox + u, Y = oy + v, x, y;
                if (rot == 90) { x = Y; y = H - 1 - X; }
                else if (rot == 180) { x = W - 1 - X; y = H - 1 - Y; }
                else if (rot == 270) { x = W - 1 - Y; y = X; }
                else { x = X; y = Y; }
                g[v * cw + u] = yuv.y[y * yuv.ys + x];
            }
        }
        com.getcapacitor.JSObject r = new com.getcapacitor.JSObject();
        r.put("b64", Base64.encodeToString(g, Base64.NO_WRAP));
        r.put("w", cw); r.put("h", ch); r.put("W", dW); r.put("H", dH); r.put("ox", ox); r.put("oy", oy); r.put("fpx", fpx);
        return r;
    }

    /** Copia de los planos YUV_420_888 (la Image hay que soltarla enseguida). */
    private static final class Yuv {
        final byte[] y, u, v; final int ys, cs, cps;
        Yuv(Image img, boolean color) {
            Image.Plane[] p = img.getPlanes();
            y = copia(p[0].getBuffer()); ys = p[0].getRowStride();
            if (color) { u = copia(p[1].getBuffer()); v = copia(p[2].getBuffer()); cs = p[1].getRowStride(); cps = p[1].getPixelStride(); }
            else { u = null; v = null; cs = 0; cps = 0; }
        }
        private static byte[] copia(ByteBuffer b) { b.rewind(); byte[] a = new byte[b.remaining()]; b.get(a); return a; }
    }

    private void dibujarFondo() {
        GLES20.glDisable(GLES20.GL_DEPTH_TEST);
        GLES20.glDepthMask(false);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, tex);
        GLES20.glUseProgram(prog);
        quad.position(0); uvs.position(0);
        GLES20.glVertexAttribPointer(aPos, 2, GLES20.GL_FLOAT, false, 0, quad);
        GLES20.glVertexAttribPointer(aTex, 2, GLES20.GL_FLOAT, false, 0, uvs);
        GLES20.glEnableVertexAttribArray(aPos);
        GLES20.glEnableVertexAttribArray(aTex);
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GLES20.glDisableVertexAttribArray(aPos);
        GLES20.glDisableVertexAttribArray(aTex);
        GLES20.glDepthMask(true);
        GLES20.glEnable(GLES20.GL_DEPTH_TEST);
    }

    private static int shader(int tipo, String src) {
        int s = GLES20.glCreateShader(tipo);
        GLES20.glShaderSource(s, src);
        GLES20.glCompileShader(s);
        return s;
    }

    private static FloatBuffer buf(float[] a) {
        FloatBuffer b = ByteBuffer.allocateDirect(a.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        b.put(a); b.position(0);
        return b;
    }
}
