import { Body, Controller, Headers, Post } from '@nestjs/common';
import { PayoutDto } from './payouts.dto';
import { PayoutsUseCase } from './payouts.use-case';
@Controller('payouts')
export class PayoutsController {
  constructor(private readonly uc: PayoutsUseCase) {}
  @Post('process') async process(
    @Headers('authorization') auth: string,
    @Body() d: PayoutDto,
  ) {
    return {
      data: await this.uc.exec(
        (auth ?? '').replace(/^Bearer\s+/i, ''),
        d,
        true,
      ),
    };
  }
  @Post('status') async status(
    @Headers('authorization') auth: string,
    @Body() d: PayoutDto,
  ) {
    return {
      data: await this.uc.exec(
        (auth ?? '').replace(/^Bearer\s+/i, ''),
        d,
        false,
      ),
    };
  }
}
