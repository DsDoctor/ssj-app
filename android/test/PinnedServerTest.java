package com.dsdoctor.ledger;

import java.net.Proxy;
import java.net.URL;
import java.util.Scanner;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;

public final class PinnedServerTest {
    private static void check(boolean condition) {
        if (!condition) throw new AssertionError();
    }
    public static void main(String[] args) throws Exception {
        check(PinnedServer.address("192.168.0.10").equals("192.168.0.10:9443"));
        check(PinnedServer.address("https://172.31.10.2:2244/").equals("172.31.10.2:2244"));
        for (String rejected : new String[] {"10.0.2.256","10.00.0.5","10.0.2.2:0","10.1.2.3:65536",
                "172.32.1.1","172.15.1.1","192.169.0.1","127.0.0.1","8.8.8.8","[::1]",
                "example.invalid","10.0.0.1@unexpected.invalid","http://10.0.0.1","10.0.0.1/path"}) {
            try {
                PinnedServer.address(rejected);
                throw new AssertionError("unexpectedly accepted " + rejected);
            } catch (IllegalArgumentException expected) { }
        }
        String host = "10.0.2.2:" + Integer.parseInt(args[0]);
        PinnedServer.ConnectionFactory local = url -> (HttpsURLConnection)
                new URL("https", "127.0.0.1", url.getPort(), url.getPath().replace("/v2/", "/v1/")).openConnection(Proxy.NO_PROXY);
        String code = new Scanner(System.in, "UTF-8").nextLine();
        check(PinnedServer.pairingCode(code.substring(0,12).toUpperCase() + " - " + code.substring(12)).equals(code));
        String pin = code.substring(0, 24);
        String payload = "{\"empty\":true,\"code\":\"" + code.substring(24) + "\"}";
        String wrongPin = (pin.startsWith("0") ? "1" : "0") + pin.substring(1);
        try {
            new PinnedServer(host, wrongPin, local).request("POST", "", payload);
            throw new AssertionError("accepted wrong certificate");
        } catch (SSLException expected) { }
        PinnedServer pairing = new PinnedServer(host, pin, local);
        PinnedServer.Response paired = pairing.request("POST", "", payload);
        check(paired.status == 200 && paired.body.contains("\"revision\":0"));
        Matcher m = Pattern.compile("\"token\":\"([0-9a-f]{64})\"").matcher(paired.body);
        check(m.find());
        String token = m.group(1);
        check(pairing.request("POST", "", payload).status == 401);
        String certificate = pairing.certificate();
        check(certificate.length() == 64 && certificate.startsWith(pin));
        String wrongFullPin = certificate.substring(0, 63) + (certificate.endsWith("0") ? "1" : "0");
        try {
            new PinnedServer(host, wrongFullPin, local).request("GET", token, null);
            throw new AssertionError("accepted wrong full certificate digest");
        } catch (SSLException expected) { }
        PinnedServer server = new PinnedServer(host, certificate, local);
        String data = "{\\\"schema\\\":1,\\\"entries\\\":[],\\\"categories\\\":[],"
            + "\\\"note\\\":\\\"早餐 🍵\\\"}";
        String snapshot = "{\"revision\":7,\"data\":\"" + data + "\"}";
        check(server.request("PUT", token, snapshot).status == 200);
        check(server.request("PUT", token, snapshot).status == 200);
        check(server.request("PUT", token, snapshot.replace("早餐", "晚餐")).status == 409);
        check(server.request("PUT", token, snapshot.replace(":7,", ":6,")).status == 409);
        check(server.request("GET", token, null).body.equals(snapshot));
        String invalidToken = (token.startsWith("0") ? "1" : "0") + token.substring(1);
        check(server.request("GET", invalidToken, null).status == 401);
        System.out.println("PASS · private address checks, certificate pin, pair/replay, PUT/retry, conflicts, GET, invalid token");
    }
}
