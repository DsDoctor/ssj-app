package com.dsdoctor.ledger;

import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.LinkAddress;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.RouteInfo;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.ByteBuffer;
import java.net.Proxy;
import javax.net.ssl.HttpsURLConnection;

final class HomeWifi {
    final String gateway;
    private final Network network;

    private HomeWifi(Network network, String gateway) {
        this.network = network;
        this.gateway = gateway;
    }

    // A gateway address is a routing hint, not an identity. TLS pinning authenticates the server.
    static HomeWifi select(ConnectivityManager manager, String host, String expected, boolean preview) throws IOException {
        // Re-parse before InetAddress to guarantee a numeric address without DNS.
        String ip = PinnedServer.address(host).split(":")[0];
        int dest = ByteBuffer.wrap(InetAddress.getByName(ip).getAddress()).getInt();
        boolean changed = false;
        for (Network net : manager.getAllNetworks()) {
            NetworkCapabilities nc = manager.getNetworkCapabilities(net);
            if (nc == null || !nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || !nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) continue;
            LinkProperties props = manager.getLinkProperties(net);
            if (props == null) continue;
            boolean local = preview && "10.0.2.2".equals(ip);
            for (LinkAddress link : props.getLinkAddresses()) {
                if (!(link.getAddress() instanceof Inet4Address) || link.getPrefixLength() == 0) continue;
                int source = ByteBuffer.wrap(link.getAddress().getAddress()).getInt();
                int mask = -1 << (32 - link.getPrefixLength());
                if ((source & mask) == (dest & mask)) local = true;
            }
            if (!local) { changed = true; continue; }
            for (RouteInfo route : props.getRoutes()) {
                if (!route.isDefaultRoute() || !(route.getGateway() instanceof Inet4Address)) continue;
                String gateway = route.getGateway().getHostAddress();
                if (expected.isEmpty() || expected.equals(gateway)) return new HomeWifi(net, gateway);
                changed = true;
            }
        }
        throw new Unavailable(changed ? "请连接配对时的家庭 Wi-Fi" : "请先连接家庭 Wi-Fi");
    }

    PinnedServer server(String address, String pin) throws java.security.GeneralSecurityException {
        return new PinnedServer(address, pin,
            url -> (HttpsURLConnection) network.openConnection(url, Proxy.NO_PROXY));
    }

    static final class Unavailable extends IOException {
        Unavailable(String message) { super(message); }
    }
}
