package es.nubemovil.app;

import android.Manifest;
import android.app.NotificationManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Rect;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Size;
import android.util.SizeF;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.getcapacitor.PermissionState;
import android.graphics.Color;
import android.view.ViewGroup;
import android.webkit.WebView;
import com.google.ar.core.ArCoreApk;
import com.google.ar.core.Session;
import com.google.ar.core.exceptions.UnavailableException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/** Puente entre la app web y Android: servicio en segundo plano, focal real de la cámara y guardado de ficheros. */
@CapacitorPlugin(name = "Nubemovil", permissions = { @Permission(alias = "camara", strings = { Manifest.permission.CAMERA }) })
public class NubemovilPlugin extends Plugin {

    private boolean enPrimerPlano = true;
    private final Map<String, File> guardando = new HashMap<>();
    private final Map<String, String> tipos = new HashMap<>();

    @Override
    protected void handleOnResume() {
        enPrimerPlano = true;
        if (ar != null) {
            try { ar.session.resume(); ar.vista.onResume(); } catch (Exception e) { /* se verá como seguimiento parado */ }
        }
    }

    @Override
    protected void handleOnPause() {
        enPrimerPlano = false;
        if (ar != null) { ar.vista.onPause(); ar.session.pause(); }
    }

    // ---------- ARCore: posición del móvil respecto al centro de la parcela ----------

    private ArCamara ar;
    private boolean instalacionPedida = false;

    @PluginMethod
    public void arDisponible(PluginCall call) {
        ArCoreApk.Availability a = ArCoreApk.getInstance().checkAvailability(getContext());
        JSObject r = new JSObject();
        r.put("estado", a.name());
        r.put("soportado", a.isSupported());
        r.put("transitorio", a.isTransient());
        call.resolve(r);
    }

    @PluginMethod
    public void arIniciar(PluginCall call) {
        if (getPermissionState("camara") != PermissionState.GRANTED) { requestPermissionForAlias("camara", call, "permisoCamaraAr"); return; }
        iniciarAr(call);
    }

    @PermissionCallback
    private void permisoCamaraAr(PluginCall call) {
        if (getPermissionState("camara") == PermissionState.GRANTED) iniciarAr(call);
        else call.reject("Sin permiso de cámara");
    }

    private void iniciarAr(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (ar == null) {
                    ArCoreApk.InstallStatus st = ArCoreApk.getInstance().requestInstall(getActivity(), !instalacionPedida);
                    if (st == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                        instalacionPedida = true;
                        JSObject r = new JSObject(); r.put("estado", "instalando"); call.resolve(r); return;
                    }
                    Session s = ArCamara.crearSesion(getActivity());
                    ar = new ArCamara(getActivity(), s);
                    WebView wv = getBridge().getWebView();
                    ((ViewGroup) wv.getParent()).addView(ar.vista, 0, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                    wv.setBackgroundColor(Color.TRANSPARENT);
                    s.resume();
                }
                JSObject r = new JSObject(); r.put("estado", "ok"); r.put("res", ar.resolucion()); call.resolve(r);
            } catch (UnavailableException e) {
                pararAr();
                call.reject("ARCore no está disponible en este móvil (" + e.getClass().getSimpleName() + ")");
            } catch (Exception e) {
                pararAr();
                call.reject("No se pudo iniciar ARCore: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void arParar(PluginCall call) {
        getActivity().runOnUiThread(() -> { pararAr(); call.resolve(); });
    }

    private void pararAr() {
        if (ar == null) return;
        ArCamara a = ar; ar = null;
        try { a.vista.onPause(); } catch (Exception e) { /* */ }
        try { a.session.pause(); } catch (Exception e) { /* */ }
        ViewGroup padre = (ViewGroup) a.vista.getParent();
        if (padre != null) padre.removeView(a.vista);
        a.cerrar();
        try { a.session.close(); } catch (Exception e) { /* */ }
        getBridge().getWebView().setBackgroundColor(Color.WHITE);
    }

    @PluginMethod
    public void arEstado(PluginCall call) {
        if (ar == null) { call.reject("ARCore parado"); return; }
        call.resolve(ar.estado());
    }

    private ArCamara.Respuesta resp(PluginCall call) {
        return new ArCamara.Respuesta() {
            public void ok(JSObject r) { call.resolve(r); }
            public void error(String m) { call.reject(m); }
        };
    }

    @PluginMethod
    public void arCentro(PluginCall call) { if (ar == null) call.reject("ARCore parado"); else ar.marcarCentro(resp(call)); }

    @PluginMethod
    public void arFoto(PluginCall call) { if (ar == null) call.reject("ARCore parado"); else ar.foto(resp(call)); }

    @PluginMethod
    public void arGris(PluginCall call) { if (ar == null) call.reject("ARCore parado"); else ar.gris(resp(call)); }

    // ---------- cálculo en segundo plano ----------

    @PluginMethod
    public void iniciarProceso(PluginCall call) {
        Context c = getContext();
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            // Sin este permiso el servicio funciona igual, pero la notificación no se ve.
            getActivity().requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 7301);
        }
        Intent i = new Intent(c, ProcesoService.class)
            .putExtra(ProcesoService.EXTRA_TEXTO, call.getString("texto", "Preparando…"))
            .putExtra(ProcesoService.EXTRA_FRAC, call.getDouble("frac", -1.0));
        try {
            ContextCompat.startForegroundService(c, i);
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo iniciar el servicio: " + e.getMessage());
        }
    }

    @PluginMethod
    public void progresoProceso(PluginCall call) {
        Context c = getContext();
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(ProcesoService.ID, ProcesoService.notificacion(c, call.getString("texto", ""), call.getDouble("frac", -1.0)));
        call.resolve();
    }

    @PluginMethod
    public void terminarProceso(PluginCall call) {
        Context c = getContext();
        c.stopService(new Intent(c, ProcesoService.class));
        String texto = call.getString("texto", "");
        if (!enPrimerPlano && texto != null && !texto.isEmpty()) {
            ProcesoService.canales(c);
            NotificationManager nm = c.getSystemService(NotificationManager.class);
            if (nm != null) nm.notify(ProcesoService.ID_FIN, new NotificationCompat.Builder(c, ProcesoService.CANAL_FIN)
                .setSmallIcon(R.drawable.ic_stat_nube)
                .setContentTitle(Boolean.TRUE.equals(call.getBoolean("ok", true)) ? "Nube de puntos lista" : "El cálculo ha fallado")
                .setContentText(texto)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(texto))
                .setAutoCancel(true)
                .setContentIntent(ProcesoService.abrirApp(c))
                .build());
        }
        call.resolve();
    }

    @PluginMethod
    public void version(PluginCall call) {
        JSObject r = new JSObject();
        try {
            android.content.pm.PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            r.put("version", pi.versionName);
            r.put("codigo", Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode);
        } catch (Exception e) { r.put("version", "?"); }
        call.resolve(r);
    }

    // ---------- focal real de la cámara trasera ----------

    @PluginMethod
    public void camara(PluginCall call) {
        try {
            CameraManager cm = (CameraManager) getContext().getSystemService(Context.CAMERA_SERVICE);
            JSArray todas = new JSArray();
            JSObject principal = null;
            for (String id : cm.getCameraIdList()) {
                CameraCharacteristics ch = cm.getCameraCharacteristics(id);
                Integer facing = ch.get(CameraCharacteristics.LENS_FACING);
                if (facing == null || facing != CameraCharacteristics.LENS_FACING_BACK) continue;
                JSObject o = describir(id, ch);
                if (o == null) continue;
                todas.put(o);
                if (principal == null) principal = o; // Chrome/WebView abre por defecto la primera trasera
            }
            if (principal == null) { call.reject("No se encontró cámara trasera con datos de focal"); return; }
            JSObject r = new JSObject();
            r.put("f35", principal.getDouble("f35"));
            r.put("principal", principal);
            r.put("traseras", todas);
            r.put("modelo", Build.MANUFACTURER + " " + Build.MODEL);
            call.resolve(r);
        } catch (Exception e) {
            call.reject("No se pudo leer la cámara: " + e.getMessage());
        }
    }

    private JSObject describir(String id, CameraCharacteristics ch) {
        float[] focales = ch.get(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS);
        SizeF fisico = ch.get(CameraCharacteristics.SENSOR_INFO_PHYSICAL_SIZE);
        Size pixeles = ch.get(CameraCharacteristics.SENSOR_INFO_PIXEL_ARRAY_SIZE);
        Rect activa = ch.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
        if (focales == null || focales.length == 0 || fisico == null) return null;
        double f = focales[0];
        // Zona activa del sensor en mm (la imagen sale de ahí, no de todo el sensor)
        double aw = fisico.getWidth(), ah = fisico.getHeight();
        if (pixeles != null && activa != null && pixeles.getWidth() > 0 && pixeles.getHeight() > 0) {
            aw = fisico.getWidth() * activa.width() / (double) pixeles.getWidth();
            ah = fisico.getHeight() * activa.height() / (double) pixeles.getHeight();
        }
        double diag = Math.hypot(aw, ah);
        double f35 = f * 43.2666 / diag;
        String fuente = "focal y tamaño del sensor";
        // Si el fabricante da la calibración intrínseca (fx en píxeles de la zona activa), es más precisa.
        float[] intr = Build.VERSION.SDK_INT >= 28 ? ch.get(CameraCharacteristics.LENS_INTRINSIC_CALIBRATION) : null;
        if (intr != null && intr.length >= 2 && intr[0] > 0 && activa != null && activa.width() > 0) {
            double fx = (intr[0] + intr[1]) / 2.0;
            double f35i = fx * 43.2666 / Math.hypot(activa.width(), activa.height());
            if (Math.abs(f35i / f35 - 1) < 0.25) { f35 = f35i; fuente = "calibración intrínseca del fabricante"; }
        }
        JSObject o = new JSObject();
        o.put("id", id);
        o.put("f35", Math.round(f35 * 10) / 10.0);
        o.put("focalMM", f);
        o.put("sensorMM", String.format(java.util.Locale.ROOT, "%.2f x %.2f", aw, ah));
        o.put("fuente", fuente);
        return o;
    }

    // ---------- guardar / compartir ficheros (la WebView no descarga blobs ni tiene navigator.share) ----------

    @PluginMethod
    public void guardarInicio(PluginCall call) {
        try {
            String nombre = limpiar(call.getString("nombre", "nubemovil.bin"));
            // Carpeta propia por guardado: dos exportaciones con el mismo nombre a la vez (doble toque, LAS y LAS inventario)
            // escribían en el mismo fichero y lo mezclaban (LAS ilegible).
            String id = Long.toString(System.nanoTime());
            File dir = new File(new File(getContext().getCacheDir(), "export"), id);
            dir.mkdirs();
            File f = new File(dir, nombre);
            new FileOutputStream(f).close();
            guardando.put(id, f);
            tipos.put(id, call.getString("tipo", "application/octet-stream"));
            JSObject r = new JSObject(); r.put("id", id); call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void guardarTrozo(PluginCall call) {
        File f = guardando.get(call.getString("id", ""));
        if (f == null) { call.reject("Guardado desconocido"); return; }
        try (OutputStream os = new FileOutputStream(f, true)) {
            os.write(Base64.decode(call.getString("b64", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    @PluginMethod
    public void guardarFin(PluginCall call) {
        String id = call.getString("id", "");
        File f = guardando.remove(id);
        String tipo = tipos.remove(id);
        if (f == null) { call.reject("Guardado desconocido"); return; }
        try {
            JSObject r = new JSObject();
            if (Boolean.TRUE.equals(call.getBoolean("compartir", false))) {
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
                Intent send = new Intent(Intent.ACTION_SEND).setType(tipo).putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, f.getName());
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(chooser);
                r.put("compartido", true);
            } else {
                r.put("ruta", aDescargas(f, tipo));
                f.delete();
            }
            call.resolve(r);
        } catch (Exception e) { call.reject(e.getMessage()); }
    }

    /** Copia el fichero a Descargas/NubeMovil y devuelve una ruta legible para el usuario. */
    private String aDescargas(File f, String tipo) throws Exception {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentResolver cr = getContext().getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, f.getName());
            v.put(MediaStore.MediaColumns.MIME_TYPE, tipo);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/NubeMovil");
            Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new Exception("No se pudo crear el fichero en Descargas");
            try (InputStream in = new FileInputStream(f); OutputStream out = cr.openOutputStream(uri)) { copiar(in, out); }
            return "Descargas/NubeMovil/" + f.getName();
        }
        // Android 8 y 9: Descargas si hay permiso; si no, la carpeta de la app en el almacenamiento externo.
        try {
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "NubeMovil");
            dir.mkdirs();
            File dst = new File(dir, f.getName());
            try (InputStream in = new FileInputStream(f); OutputStream out = new FileOutputStream(dst)) { copiar(in, out); }
            return "Descargas/NubeMovil/" + f.getName();
        } catch (Exception e) {
            File dst = new File(getContext().getExternalFilesDir(null), f.getName());
            try (InputStream in = new FileInputStream(f); OutputStream out = new FileOutputStream(dst)) { copiar(in, out); }
            return dst.getAbsolutePath();
        }
    }

    private static void copiar(InputStream in, OutputStream out) throws Exception {
        byte[] b = new byte[1 << 16]; int n;
        while ((n = in.read(b)) > 0) out.write(b, 0, n);
    }

    private static String limpiar(String s) {
        String t = s.replaceAll("[\\\\/:*?\"<>|]+", "_").trim();
        return t.isEmpty() ? "nubemovil.bin" : t;
    }
}
