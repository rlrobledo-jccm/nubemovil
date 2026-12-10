package es.nubemovil.app;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NubemovilPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Que Android no rebaje ni mate el proceso que ejecuta el JavaScript (y el worker de cálculo)
        // cuando la app pasa a segundo plano o se apaga la pantalla.
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv != null) wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
    }
}
