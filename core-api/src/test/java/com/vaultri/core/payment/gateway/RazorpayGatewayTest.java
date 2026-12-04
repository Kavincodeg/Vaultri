package com.vaultri.core.payment.gateway;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.vaultri.core.payment.config.RazorpayProperties;
import com.vaultri.core.payment.exception.GatewayUnavailableException;
import com.vaultri.core.payment.gateway.dto.CreateLinkRequest;
import com.vaultri.core.payment.gateway.dto.PaymentLinkResponse;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

import java.net.SocketTimeoutException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.*;
import static org.springframework.test.web.client.response.MockRestResponseCreators.*;

class RazorpayGatewayTest {

    private RazorpayGateway razorpayGateway;
    private MockRestServiceServer mockServer;
    private RazorpayProperties properties;

    @BeforeEach
    void setUp() {
        MockEnvironment env = new MockEnvironment();
        properties = new RazorpayProperties(env);
        properties.setKeyId("rzp_test_key123");
        properties.setKeySecret("rzp_test_secret456");
        properties.setBaseUrl("https://api.razorpay.com");
        properties.setLinkExpiryDays(30);

        RestClient.Builder builder = RestClient.builder();
        mockServer = MockRestServiceServer.bindTo(builder).build();
        razorpayGateway = new RazorpayGateway(properties, builder);
    }

    @Test
    @DisplayName("createPaymentLink: sends correct URL, Basic Auth, amount in paise, notify false, no customer object, expire_by, notes, and parses response")
    void testCreatePaymentLinkSuccess() {
        UUID paymentId = UUID.randomUUID();
        UUID dealId = UUID.randomUUID();
        Instant dueDate = Instant.now().plus(5, ChronoUnit.DAYS);

        CreateLinkRequest request = new CreateLinkRequest(
                paymentId,
                50000L,
                "Website Redesign",
                dealId,
                dueDate
        );

        String responseJson = """
                {
                  "id": "plink_test_98765",
                  "short_url": "https://rzp.io/i/fake123",
                  "status": "created"
                }
                """;

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("Authorization", org.hamcrest.Matchers.startsWith("Basic ")))
                .andExpect(content().contentType(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.amount").value(50000))
                .andExpect(jsonPath("$.currency").value("INR"))
                .andExpect(jsonPath("$.reference_id").value(paymentId.toString()))
                .andExpect(jsonPath("$.description").value("Website Redesign"))
                .andExpect(jsonPath("$.reminder_enable").value(false))
                .andExpect(jsonPath("$.notify.sms").value(false))
                .andExpect(jsonPath("$.notify.email").value(false))
                .andExpect(jsonPath("$.customer").doesNotExist())
                .andExpect(jsonPath("$.callback_url").doesNotExist())
                .andExpect(jsonPath("$.expire_by").value(dueDate.getEpochSecond()))
                .andExpect(jsonPath("$.notes.dealId").value(dealId.toString()))
                .andRespond(withSuccess(responseJson, MediaType.APPLICATION_JSON));

        PaymentLinkResponse response = razorpayGateway.createPaymentLink(request);
        mockServer.verify();

        assertThat(response.linkId()).isEqualTo("plink_test_98765");
        assertThat(response.shortUrl()).isEqualTo("https://rzp.io/i/fake123");
    }

    @Test
    @DisplayName("createPaymentLink: sends callback_url (without trailing slash) and callback_method=get when APP_BASE_URL is valid https")
    void testCreatePaymentLinkWithValidHttpsAppBaseUrl() {
        properties.setAppBaseUrl("https://vaultri.vercel.app/");
        UUID paymentId = UUID.randomUUID();
        UUID dealId = UUID.randomUUID();
        Instant dueDate = Instant.now().plus(5, ChronoUnit.DAYS);

        CreateLinkRequest request = new CreateLinkRequest(
                paymentId, 50000L, "Website Redesign", dealId, dueDate
        );

        String responseJson = """
                {
                  "id": "plink_cb_123",
                  "short_url": "https://rzp.io/i/cb123",
                  "status": "created"
                }
                """;

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(jsonPath("$.callback_url").value("https://vaultri.vercel.app/dashboard/" + dealId + "?paid=1"))
                .andExpect(jsonPath("$.callback_method").value("get"))
                .andRespond(withSuccess(responseJson, MediaType.APPLICATION_JSON));

        PaymentLinkResponse response = razorpayGateway.createPaymentLink(request);
        mockServer.verify();
        assertThat(response.linkId()).isEqualTo("plink_cb_123");
    }

    @Test
    @DisplayName("createPaymentLink: allows http APP_BASE_URL outside prod profile")
    void testCreatePaymentLinkWithHttpOutsideProd() {
        MockEnvironment devEnv = new MockEnvironment();
        devEnv.setActiveProfiles("dev");
        RazorpayProperties devProps = new RazorpayProperties(devEnv);
        devProps.setKeyId("rzp_test_key123");
        devProps.setKeySecret("rzp_test_secret456");
        devProps.setBaseUrl("https://api.razorpay.com");
        devProps.setAppBaseUrl("http://localhost:3000/");

        RestClient.Builder builder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
        RazorpayGateway gateway = new RazorpayGateway(devProps, builder);

        UUID dealId = UUID.randomUUID();
        CreateLinkRequest request = new CreateLinkRequest(
                UUID.randomUUID(), 50000L, "Local Dev Deal", dealId, null
        );

        server.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(jsonPath("$.callback_url").value("http://localhost:3000/dashboard/" + dealId + "?paid=1"))
                .andExpect(jsonPath("$.callback_method").value("get"))
                .andRespond(withSuccess("{\"id\":\"plink_dev\",\"short_url\":\"https://rzp.io/i/dev\"}", MediaType.APPLICATION_JSON));

        PaymentLinkResponse response = gateway.createPaymentLink(request);
        server.verify();
        assertThat(response.linkId()).isEqualTo("plink_dev");
    }

    @Test
    @DisplayName("createPaymentLink: omits callback_url and callback_method and logs warning without values when APP_BASE_URL is unset or invalid")
    void testCreatePaymentLinkOmitsCallbackUrlWhenInvalidOrUnset() {
        Logger logger = (Logger) LoggerFactory.getLogger(RazorpayGateway.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);

        try {
            // 1. Unset / blank APP_BASE_URL
            properties.setAppBaseUrl("   ");
            UUID dealId = UUID.randomUUID();
            CreateLinkRequest req1 = new CreateLinkRequest(UUID.randomUUID(), 50000L, "Blank URL", dealId, null);

            mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                    .andExpect(jsonPath("$.callback_url").doesNotExist())
                    .andExpect(jsonPath("$.callback_method").doesNotExist())
                    .andRespond(withSuccess("{\"id\":\"plink_blank\",\"short_url\":\"https://rzp.io/i/b\"}", MediaType.APPLICATION_JSON));
            razorpayGateway.createPaymentLink(req1);
            mockServer.verify();

            // 2. Malformed APP_BASE_URL
            mockServer.reset();
            properties.setAppBaseUrl("not-a-valid-url");
            CreateLinkRequest req2 = new CreateLinkRequest(UUID.randomUUID(), 50000L, "Invalid URL", dealId, null);

            mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                    .andExpect(jsonPath("$.callback_url").doesNotExist())
                    .andExpect(jsonPath("$.callback_method").doesNotExist())
                    .andRespond(withSuccess("{\"id\":\"plink_inv\",\"short_url\":\"https://rzp.io/i/i\"}", MediaType.APPLICATION_JSON));
            razorpayGateway.createPaymentLink(req2);
            mockServer.verify();

            // 3. http:// under prod profile must be rejected and omitted
            MockEnvironment prodEnv = new MockEnvironment();
            prodEnv.setActiveProfiles("prod");
            RazorpayProperties prodProps = new RazorpayProperties(prodEnv);
            prodProps.setKeyId("rzp_live_123");
            prodProps.setKeySecret("rzp_live_secret");
            prodProps.setBaseUrl("https://api.razorpay.com");
            prodProps.setAppBaseUrl("http://insecure-app.example.com");

            RestClient.Builder builder = RestClient.builder();
            MockRestServiceServer prodServer = MockRestServiceServer.bindTo(builder).build();
            RazorpayGateway prodGateway = new RazorpayGateway(prodProps, builder);

            CreateLinkRequest req3 = new CreateLinkRequest(UUID.randomUUID(), 50000L, "Prod HTTP URL", dealId, null);
            prodServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                    .andExpect(jsonPath("$.callback_url").doesNotExist())
                    .andExpect(jsonPath("$.callback_method").doesNotExist())
                    .andRespond(withSuccess("{\"id\":\"plink_prod\",\"short_url\":\"https://rzp.io/i/p\"}", MediaType.APPLICATION_JSON));
            prodGateway.createPaymentLink(req3);
            prodServer.verify();

            List<ILoggingEvent> warnings = appender.list.stream()
                    .filter(e -> e.getLevel() == Level.WARN)
                    .toList();
            assertThat(warnings).hasSize(3);
            for (ILoggingEvent event : warnings) {
                assertThat(event.getFormattedMessage())
                        .doesNotContain("not-a-valid-url")
                        .doesNotContain("insecure-app.example.com")
                        .doesNotContain(dealId.toString());
            }
        } finally {
            logger.detachAppender(appender);
        }
    }

    @Test
    @DisplayName("createPaymentLink: 4xx error maps to GatewayUnavailableException without leaking credentials")
    void testCreatePaymentLink4xxError() {
        CreateLinkRequest request = new CreateLinkRequest(
                UUID.randomUUID(), 50000L, "Desc", UUID.randomUUID(), null
        );

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                .andRespond(withStatus(HttpStatus.BAD_REQUEST).body("{\"error\":{\"description\":\"Invalid params\"}}"));

        assertThatThrownBy(() -> razorpayGateway.createPaymentLink(request))
                .isInstanceOf(GatewayUnavailableException.class)
                .hasMessageNotContaining("rzp_test_secret456")
                .hasMessageNotContaining("Authorization");
    }

    @Test
    @DisplayName("createPaymentLink: 5xx error maps to GatewayUnavailableException without leaking credentials")
    void testCreatePaymentLink5xxError() {
        CreateLinkRequest request = new CreateLinkRequest(
                UUID.randomUUID(), 50000L, "Desc", UUID.randomUUID(), null
        );

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                .andRespond(withServerError().body("Internal Server Error"));

        assertThatThrownBy(() -> razorpayGateway.createPaymentLink(request))
                .isInstanceOf(GatewayUnavailableException.class)
                .hasMessageNotContaining("rzp_test_secret456")
                .hasMessageNotContaining("Authorization");
    }

    @Test
    @DisplayName("createPaymentLink: timeout / IO error maps to GatewayUnavailableException without leaking credentials")
    void testCreatePaymentLinkTimeout() {
        CreateLinkRequest request = new CreateLinkRequest(
                UUID.randomUUID(), 50000L, "Desc", UUID.randomUUID(), null
        );

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links"))
                .andRespond(withException(new SocketTimeoutException("Read timed out")));

        assertThatThrownBy(() -> razorpayGateway.createPaymentLink(request))
                .isInstanceOf(GatewayUnavailableException.class)
                .hasMessageNotContaining("rzp_test_secret456")
                .hasMessageNotContaining("Authorization");
    }

    @Test
    @DisplayName("findPaymentLinkByReferenceId: returns matching link when collection has items")
    void testFindPaymentLinkByReferenceIdFound() {
        String refId = UUID.randomUUID().toString();
        String responseJson = """
                {
                  "entity": "collection",
                  "count": 1,
                  "items": [
                    {
                      "id": "plink_lookup_12345",
                      "reference_id": "%s",
                      "short_url": "https://rzp.io/i/plink_lookup_12345",
                      "status": "created"
                    }
                  ]
                }
                """.formatted(refId);

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links?reference_id=" + refId))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header("Authorization", org.hamcrest.Matchers.startsWith("Basic ")))
                .andRespond(withSuccess(responseJson, MediaType.APPLICATION_JSON));

        Optional<PaymentLinkResponse> result = razorpayGateway.findPaymentLinkByReferenceId(refId);
        mockServer.verify();

        assertThat(result).isPresent();
        assertThat(result.get().linkId()).isEqualTo("plink_lookup_12345");
        assertThat(result.get().shortUrl()).isEqualTo("https://rzp.io/i/plink_lookup_12345");
        assertThat(result.get().status()).isEqualTo("created");
    }

    @Test
    @DisplayName("findPaymentLinkByReferenceId: lookup response item without status field maps to status unknown; item with created maps to created")
    void testFindPaymentLinkByReferenceIdMissingStatusMapsToUnknown() {
        String refId = UUID.randomUUID().toString();
        String responseJson = """
                {
                  "entity": "collection",
                  "count": 1,
                  "items": [
                    {
                      "id": "plink_lookup_no_status",
                      "reference_id": "%s",
                      "short_url": "https://rzp.io/i/plink_lookup_no_status"
                    }
                  ]
                }
                """.formatted(refId);

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links?reference_id=" + refId))
                .andExpect(method(HttpMethod.GET))
                .andExpect(header("Authorization", org.hamcrest.Matchers.startsWith("Basic ")))
                .andRespond(withSuccess(responseJson, MediaType.APPLICATION_JSON));

        Optional<PaymentLinkResponse> result = razorpayGateway.findPaymentLinkByReferenceId(refId);
        mockServer.verify();

        assertThat(result).isPresent();
        assertThat(result.get().linkId()).isEqualTo("plink_lookup_no_status");
        assertThat(result.get().status()).isEqualTo("unknown");
    }

    @Test
    @DisplayName("findPaymentLinkByReferenceId: returns empty when items list is empty")
    void testFindPaymentLinkByReferenceIdEmpty() {
        String refId = UUID.randomUUID().toString();
        String responseJson = """
                {
                  "entity": "collection",
                  "count": 0,
                  "items": []
                }
                """;

        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links?reference_id=" + refId))
                .andExpect(method(HttpMethod.GET))
                .andRespond(withSuccess(responseJson, MediaType.APPLICATION_JSON));

        Optional<PaymentLinkResponse> result = razorpayGateway.findPaymentLinkByReferenceId(refId);
        mockServer.verify();

        assertThat(result).isEmpty();
    }

    @Test
    @DisplayName("cancelPaymentLink: sends correct URL, Basic Auth, empty JSON body, and succeeds")
    void testCancelPaymentLinkSuccess() {
        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links/plink_12345/cancel"))
                .andExpect(method(HttpMethod.POST))
                .andExpect(header("Authorization", org.hamcrest.Matchers.startsWith("Basic ")))
                .andExpect(content().string("{}"))
                .andRespond(withSuccess("{\"id\":\"plink_12345\",\"status\":\"cancelled\"}", MediaType.APPLICATION_JSON));

        razorpayGateway.cancelPaymentLink("plink_12345");
        mockServer.verify();
    }

    @Test
    @DisplayName("cancelPaymentLink: 400 throws GatewayUnavailableException without credential leakage")
    void testCancelPaymentLink400WithAnyBodyThrowsUnavailable() {
        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links/plink_already_cancelled/cancel"))
                .andRespond(withStatus(HttpStatus.BAD_REQUEST).body("{\"error\":{\"description\":\"Payment link is already cancelled\"}}"));

        assertThatThrownBy(() -> razorpayGateway.cancelPaymentLink("plink_already_cancelled"))
                .isInstanceOf(GatewayUnavailableException.class)
                .hasMessageNotContaining("rzp_test_secret456")
                .hasMessageNotContaining("Authorization");
    }

    @Test
    @DisplayName("cancelPaymentLink: 5xx server error throws GatewayUnavailableException without credential leakage")
    void testCancelPaymentLink5xxError() {
        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links/plink_server_err/cancel"))
                .andRespond(withServerError().body("Gateway Error"));

        assertThatThrownBy(() -> razorpayGateway.cancelPaymentLink("plink_server_err"))
                .isInstanceOf(GatewayUnavailableException.class)
                .hasMessageNotContaining("rzp_test_secret456")
                .hasMessageNotContaining("Authorization");
    }

    @Test
    @DisplayName("cancelPaymentLink: timeout throws GatewayUnavailableException without credential leakage")
    void testCancelPaymentLinkTimeout() {
        mockServer.expect(requestTo("https://api.razorpay.com/v1/payment_links/plink_timeout/cancel"))
                .andRespond(withException(new SocketTimeoutException("Connection timed out")));

        assertThatThrownBy(() -> razorpayGateway.cancelPaymentLink("plink_timeout"))
                .isInstanceOf(GatewayUnavailableException.class)
                .hasMessageNotContaining("rzp_test_secret456")
                .hasMessageNotContaining("Authorization");
    }
}
