// SPDX-License-Identifier: AGPL-3.0-or-later
#include "bruce_wifite_platform.h"
#include <WiFi.h>
#include <esp_wifi.h>
#include "../../HAL/SD.h"
#include <atomic>
#include <cstring>
#include <cstdio>
#include <esp_heap_caps.h>
namespace {
std::atomic<bool> leased{false};
bool prepared=false,wasConnected=false,autoReconnect=false,haveConfig=false,rawOwned=false;
wifi_mode_t previousMode=WIFI_MODE_NULL;
wifi_config_t previousConfig{};
wifi_ps_type_t previousPs=WIFI_PS_NONE;
const char *sdpath(const char *path) { return strncmp(path,"/ext/",5)==0?path+4:path; }
// --- diagnostics (last prepare + restore), exposed via `sys info` wfDiag. No
// behaviour change: these only record what prepare/restore already do. Needed
// because CORE_DEBUG_LEVEL=0 compiles log_w out, so logs are invisible on HW. ---
struct WfDiag {
    int prepOk=-1,prepPrevMode=-1,prepInitRc=0,prepStartRc=0,prepRawOwned=0;
    unsigned prepDmaLgPre=0,prepDmaLgPost=0,prepDmaFrPre=0,prepDmaFrPost=0;
    int restEntered=-1,restPrepared=0,restLeased=0,restRawOwned=0;
    int restModeBefore=-1,restStopRc=0,restDeinitRc=0;
    unsigned restDmaLgPre=0,restDmaLgPost=0,restDmaFrPre=0,restDmaFrPost=0;
} g_wfdiag;
inline unsigned dmaLg() { return (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DMA); }
inline unsigned dmaFr() { return (unsigned)heap_caps_get_free_size(MALLOC_CAP_DMA); }
}
extern "C" bool wf_platform_prepare() {
    if(prepared || leased) return false;
    previousMode=WiFi.getMode(); wasConnected=WiFi.isConnected();
    autoReconnect=WiFi.getAutoReconnect();
    haveConfig=(previousMode & WIFI_MODE_STA) && esp_wifi_get_config(WIFI_IF_STA,&previousConfig)==ESP_OK;
    esp_wifi_get_ps(&previousPs);
    g_wfdiag = WfDiag{}; g_wfdiag.prepPrevMode=(int)previousMode;
    g_wfdiag.prepDmaLgPre=dmaLg(); g_wfdiag.prepDmaFrPre=dmaFr();
    // Pre-owner guard + ownership-clean raw path. Take over the radio's full raw
    // lifecycle (so restore can esp_wifi_deinit() and return the whole DMA pool to
    // baseline -- Arduino's WiFi.mode(WIFI_OFF) only stops, never deinits, holding
    // ~28 KB of DMA and starving the next BLE/WiFi tool's contiguous-DMA gate) ONLY
    // when WiFi was off AND our esp_wifi_init() is the call that brings it up.
    //   - ESP_OK  -> we own it; restore deinits (detector.cpp startWifi model).
    //   - INIT_STATE (already initialized but reporting NULL mode) -> we do NOT own
    //     it; raw-deiniting would desync Arduino's lowLevelInitDone and brick the
    //     next WiFi.mode() user (e.g. Evil Portal) -- fall back to the gentle path.
    rawOwned = false;
    if(previousMode == WIFI_MODE_NULL) {
        wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
        cfg.dynamic_rx_buf_num=6; cfg.static_tx_buf_num=2; cfg.mgmt_sbuf_num=6;
        esp_err_t e=esp_wifi_init(&cfg);
        g_wfdiag.prepInitRc=(int)e;
        if(e==ESP_OK) {
            rawOwned=true;
        } else if(e==ESP_ERR_WIFI_INIT_STATE) {
            log_w("[wifite] wifi already initialized at prepare; gentle path, not owning deinit");
        } else {
            return false;                 // real init failure: board left as found (uninit)
        }
        if(rawOwned) {
            esp_wifi_set_storage(WIFI_STORAGE_RAM);
            esp_err_t me=esp_wifi_set_mode(WIFI_MODE_STA);
            esp_err_t se=(me==ESP_OK)?esp_wifi_start():me;
            g_wfdiag.prepStartRc=(int)se;
            if(me!=ESP_OK || se!=ESP_OK) {
                esp_wifi_deinit();        // roll our init back; leave board uninit (as found)
                rawOwned=false;
                g_wfdiag.prepOk=0; g_wfdiag.prepDmaLgPost=dmaLg(); g_wfdiag.prepDmaFrPost=dmaFr();
                return false;
            }
            esp_wifi_set_ps(WIFI_PS_NONE);
            prepared=true;
            g_wfdiag.prepRawOwned=1; g_wfdiag.prepOk=1;
            g_wfdiag.prepDmaLgPost=dmaLg(); g_wfdiag.prepDmaFrPost=dmaFr();
            return true;
        }
        // INIT_STATE leftover: fall through to the gentle Arduino path.
    }
    WiFi.setAutoReconnect(false);
    if(!WiFi.mode(WIFI_STA)) { WiFi.setAutoReconnect(autoReconnect); return false; }
    WiFi.disconnect(false,false);
    delay(100);
    prepared=true;
    g_wfdiag.prepOk=1; g_wfdiag.prepDmaLgPost=dmaLg(); g_wfdiag.prepDmaFrPost=dmaFr();
    return true;
}
extern "C" void wf_platform_restore() {
    g_wfdiag.restPrepared=prepared?1:0; g_wfdiag.restLeased=leased?1:0;
    g_wfdiag.restRawOwned=rawOwned?1:0;
    { wifi_mode_t m; g_wfdiag.restModeBefore=(esp_wifi_get_mode(&m)==ESP_OK)?(int)m:-1; }
    if(!prepared || leased) { g_wfdiag.restEntered=0; return; }
    g_wfdiag.restEntered=1;
    g_wfdiag.restDmaLgPre=dmaLg(); g_wfdiag.restDmaFrPre=dmaFr();
    esp_wifi_set_promiscuous(false); esp_wifi_set_promiscuous_rx_cb(nullptr);
    esp_wifi_scan_stop();
    if(rawOwned) {
        // Full raw release: stop + deinit frees the DMA pool (detector model).
        esp_err_t sr=esp_wifi_stop();   g_wfdiag.restStopRc=(int)sr;
        esp_err_t dr=esp_wifi_deinit(); g_wfdiag.restDeinitRc=(int)dr;
        g_wfdiag.restDmaLgPost=dmaLg(); g_wfdiag.restDmaFrPost=dmaFr();
        rawOwned=false; prepared=false;
        return;
    }
    esp_wifi_disconnect();
    if(haveConfig) esp_wifi_set_config(WIFI_IF_STA,&previousConfig);
    WiFi.mode(previousMode);
    if(previousMode!=WIFI_MODE_NULL) esp_wifi_set_ps(previousPs);
    WiFi.setAutoReconnect(autoReconnect);
    if(wasConnected && haveConfig) esp_wifi_connect();
    memset(&previousConfig,0,sizeof(previousConfig)); prepared=false;
    g_wfdiag.restDmaLgPost=dmaLg(); g_wfdiag.restDmaFrPost=dmaFr();
}
extern "C" void wf_platform_diag_json(char *out, size_t cap) {
    if(!out || !cap) return;
    snprintf(out, cap,
      "{\"prepOk\":%d,\"prepPrevMode\":%d,\"prepInitRc\":%d,\"prepStartRc\":%d,"
      "\"prepRawOwned\":%d,\"prepDmaLg\":[%u,%u],\"prepDmaFr\":[%u,%u],"
      "\"restEntered\":%d,\"restPrepared\":%d,\"restLeased\":%d,\"restRawOwned\":%d,"
      "\"restMode\":%d,\"restStopRc\":%d,\"restDeinitRc\":%d,"
      "\"restDmaLg\":[%u,%u],\"restDmaFr\":[%u,%u]}",
      g_wfdiag.prepOk,g_wfdiag.prepPrevMode,g_wfdiag.prepInitRc,g_wfdiag.prepStartRc,
      g_wfdiag.prepRawOwned,g_wfdiag.prepDmaLgPre,g_wfdiag.prepDmaLgPost,
      g_wfdiag.prepDmaFrPre,g_wfdiag.prepDmaFrPost,
      g_wfdiag.restEntered,g_wfdiag.restPrepared,g_wfdiag.restLeased,g_wfdiag.restRawOwned,
      g_wfdiag.restModeBefore,g_wfdiag.restStopRc,g_wfdiag.restDeinitRc,
      g_wfdiag.restDmaLgPre,g_wfdiag.restDmaLgPost,g_wfdiag.restDmaFrPre,g_wfdiag.restDmaFrPost);
}
extern "C" bool wlan_hal_survey_begin(bool exclusive) {
    (void)exclusive;
    bool expected=false; return prepared && leased.compare_exchange_strong(expected,true);
}
extern "C" bool wlan_hal_survey_run(void (*fn)(void*),void *ctx) {
    if(!leased || !fn) return false; fn(ctx); return true;
}
extern "C" void wlan_hal_survey_end() { leased=false; }
extern "C" const char *wlan_hal_survey_status() { return leased?"Wi-Fi reserved":"Wi-Fi released"; }
extern "C" size_t wf_checkpoint_read(const char *path,char *text,size_t cap) {
    File f=SD.open(sdpath(path),FILE_READ); if(!f || f.size()>cap) return 0;
    size_t n=f.readBytes(text,cap); f.close(); return n;
}
extern "C" bool wf_checkpoint_write(const char *path,const char *text) {
    SD.mkdir("/apps_data"); SD.mkdir("/apps_data/wifite");
    String target=sdpath(path),tmp=target+".tmp";
    File f=SD.open(tmp,FILE_WRITE); if(!f) return false;
    bool ok=f.print(text)==strlen(text); f.flush(); f.close();
    if(ok) { SD.remove(target); ok=SD.rename(tmp,target); }
    if(!ok) SD.remove(tmp); return ok;
}
extern "C" void wf_checkpoint_remove(const char *path) { SD.remove(sdpath(path)); }
