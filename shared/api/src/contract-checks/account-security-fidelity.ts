// M8 Phases 2–5: additive caller identity, safe account/capability responses and request lifecycle fidelity.
import type {
  ApiErrorCode,
  InvitationStatus,
  MailDeliveryStatus,
  OperatorLinkRequestStatus,
  RequestReissueInvitationJson,
  ResponseAcceptInvitationJson,
  ResponseErrorJson,
  ResponseInvitationPreviewJson,
  ResponseListInvitationsJson,
  ResponseOperatorLinkRequestJson,
  ResponseOwnOperatorLinkRequestJson,
  ResponseUserLoginJson,
  ResponseUserProfileJson,
} from '../index';
import type { Equal, Expect, IsNullable, IsOptional } from './assert';

export type AccountSecurityFidelityChecks = [
  Expect<Equal<IsOptional<RequestReissueInvitationJson, 'operatorId'>, true>>,
  Expect<Equal<IsNullable<RequestReissueInvitationJson['operatorId']>, true>>,
  Expect<Equal<IsOptional<ResponseUserLoginJson, 'userId'>, false>>,
  Expect<Equal<ResponseUserLoginJson['userId'], string>>,
  Expect<
    Equal<
      keyof ResponseUserProfileJson,
      'userId' | 'name' | 'email' | 'isPlatformOperator' | 'hasPassword'
    >
  >,
  Expect<Equal<ResponseUserProfileJson['isPlatformOperator'], boolean>>,
  Expect<Equal<ResponseUserProfileJson['hasPassword'], boolean>>,
  Expect<
    Equal<
      keyof ResponseInvitationPreviewJson,
      'branchId' | 'branchName' | 'role' | 'expiresAt' | 'operatorName'
    >
  >,
  // v70: the invited branch's id settles a lost accept by id; a cancelled invitation reads as Expired with its stamp.
  Expect<Equal<ResponseInvitationPreviewJson['branchId'], string>>,
  Expect<Equal<InvitationStatus, 'Pending' | 'Accepted' | 'Declined' | 'Expired'>>,
  Expect<Equal<IsOptional<ResponseErrorJson, 'errorCode'>, true>>,
  Expect<Equal<NonNullable<ResponseErrorJson['errorCode']>, ApiErrorCode>>,
  Expect<Equal<OperatorLinkRequestStatus, 'Pending' | 'Resolved'>>,
  Expect<Equal<MailDeliveryStatus, 'Pending' | 'Sent' | 'Failed'>>,
  Expect<Equal<IsOptional<ResponseOwnOperatorLinkRequestJson, 'request'>, true>>,
  Expect<Equal<IsNullable<ResponseOwnOperatorLinkRequestJson['request']>, true>>,
  Expect<Equal<IsOptional<ResponseOperatorLinkRequestJson, 'hasUsableAccount'>, false>>,
  Expect<Equal<ResponseOperatorLinkRequestJson['hasUsableAccount'], boolean>>,
  Expect<Equal<ResponseListInvitationsJson['totalCount'], number>>,
  Expect<Equal<IsOptional<ResponseAcceptInvitationJson, 'operatorId'>, true>>,
  Expect<Equal<IsNullable<ResponseAcceptInvitationJson['operatorId']>, true>>,
];
