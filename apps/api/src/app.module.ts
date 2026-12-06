import { type DynamicModule, Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "./config.js";
import { CLOCK, type Clock, systemClock } from "./common/clock.js";
import { DbModule, PG_POOL } from "./common/db.js";
import { DevSmsSender, RecordingSmsSender, SMS_SENDER, type SmsSender } from "./sms/sms.js";
import { TermiiSmsSender } from "./sms/termii.js";
import { SmsWebhooksController } from "./sms/sms-webhook.controller.js";
import { HealthController } from "./health/health.controller.js";
import { BpController } from "./bp/bp.controller.js";
import { BpService } from "./bp/bp.service.js";
import { TrainingController } from "./training/training.controller.js";
import { TrainingService } from "./training/training.service.js";
import { EnquiriesController } from "./enquiries/enquiries.controller.js";
import { EnquiriesService } from "./enquiries/enquiries.service.js";
import { AccountsService } from "./admin/accounts.service.js";
import { AuthController } from "./auth/auth.controller.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { OtpService } from "./auth/otp.service.js";
import { TokensService } from "./auth/tokens.service.js";
import { RegistrationController } from "./registration/registration.controller.js";
import { ReservationsController } from "./reservations/reservations.controller.js";
import { PassService } from "./passes/pass.service.js";
import { PassesController } from "./passes/passes.controller.js";
import { GateController } from "./gate/gate.controller.js";
import { GateAuthService } from "./gate/gate-auth.service.js";
import { GateSyncService } from "./gate/gate-sync.service.js";
import { AttendantGuard } from "./gate/attendant.guard.js";
import { DriverController } from "./driver/driver.controller.js";
import { PAYMENT_PROVIDER, type PaymentProvider } from "./payments/provider.js";
import { PaystackProvider } from "./payments/paystack.js";
import { PaymentsService } from "./payments/payments.service.js";
import { ReceiptsService } from "./payments/receipts.service.js";
import { PaymentJobs } from "./payments/payment-jobs.js";
import { PaymentsController, WebhooksController } from "./payments/payments.controller.js";
import { LocationsService } from "./locations/locations.service.js";
import { LocationsController } from "./locations/locations.controller.js";
import { AdminAuthService, AdminGuard } from "./admin/admin-auth.js";
import { AdminAuthController, AdminController } from "./admin/admin.controller.js";

export interface AppOverrides { clock?: Clock; sms?: SmsSender; payments?: PaymentProvider }

/**
 * Modular monolith (NFR-ARC-02). Module boundaries follow the requirements'
 * services so they can be split later; for sprint 1 they share one module.
 */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig, overrides: AppOverrides = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [DbModule],
      global: true,
      controllers: [AuthController, RegistrationController, ReservationsController, PassesController, GateController, DriverController, PaymentsController, WebhooksController, LocationsController, AdminAuthController, AdminController, SmsWebhooksController, HealthController, EnquiriesController, TrainingController, BpController],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: CLOCK, useValue: overrides.clock ?? systemClock },
        {
          provide: SMS_SENDER,
          inject: [PG_POOL],
          useFactory: (pool: import("pg").Pool) => new RecordingSmsSender(overrides.sms ?? smsSender(config), pool),
        },
        { provide: PAYMENT_PROVIDER, useValue: overrides.payments ?? new PaystackProvider(config.payments.paystackSecretKey, config.payments.paystackBaseUrl) },
        OtpService,
        TokensService,
        AuthGuard,
        PassService,
        GateAuthService,
        GateSyncService,
        AttendantGuard,
        PaymentsService,
        ReceiptsService,
        PaymentJobs,
        LocationsService,
        AdminAuthService,
        EnquiriesService, TrainingService, BpService,
        AccountsService,
        AdminGuard,
      ],
      exports: [APP_CONFIG, CLOCK],
    };
  }
}

function smsSender(config: AppConfig): SmsSender {
  const t = config.sms.termii;
  if (config.smsProvider === "termii" && t) {
    return new TermiiSmsSender({ apiKey: t.apiKey, senderId: t.senderId, baseUrl: t.baseUrl, channel: t.channel });
  }
  return new DevSmsSender(config.env === "development");
}
