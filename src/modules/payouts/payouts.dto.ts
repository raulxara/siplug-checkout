import {
  IsUUID,
  IsEmail,
  IsInt,
  Min,
  Max,
  IsIn,
  MaxLength,
} from 'class-validator';
export class PayoutDto {
  @IsUUID() requestId!: string;
  @IsUUID() officeId!: string;
  @IsUUID() apiCredentialId!: string;
  @IsEmail() @MaxLength(127) receiver!: string;
  @IsIn(['USD', 'BRL', 'EUR']) currency!: string;
  @IsInt() @Min(1) @Max(999999999) amountMinor!: number;
  @IsIn(['sandbox']) environment!: 'sandbox';
}
