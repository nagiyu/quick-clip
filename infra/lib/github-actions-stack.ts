import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';
import { GitHubActionsRoles, createCdkBootstrapAssumeRoleStatement } from '@nagiyu/infra-common';
import { service } from './service';

/**
 * GitHub Actions 用ロールのスタックのプロパティ
 */
export interface GitHubActionsStackProps extends cdk.StackProps {
  /**
   * このスタックを置くアカウントの環境。dev のアカウントは dev と pr、prod のアカウントは prod のロールができる
   */
  environment: 'dev' | 'prod';
}

/**
 * このリポジトリの GitHub Actions が AWS に入るための IAM ロールのスタック
 *
 * ロールができるまで CI は AWS に入れないため、最初の 1 回は合成したテンプレートを
 * 人が CloudFormation の画面から上げて作る。そのため Lambda・アセットを持たない。
 *
 * 権限は、デプロイが実際に使う操作を、このサービスの資材に絞って付ける。
 * CDK のデプロイは bootstrap のロールを引き受けて行い、そのほかに
 * スタックの出力の読み取り・public ECR へのログインを、ロールで直接行う。
 * イメージの push など、アプリのスタックに依る権限は、サービスの側で足す。
 */
export class GitHubActionsStack extends cdk.Stack {
  public readonly roles: GitHubActionsRoles;

  constructor(scope: Construct, id: string, props: GitHubActionsStackProps) {
    super(scope, id, props);

    const { environment } = props;

    // 画面から上げるテンプレートが、合成したときの認証のアカウントに縛られないよう、ARN はトークンのまま組み立てる

    this.roles = new GitHubActionsRoles(this, 'GitHubActionsRoles', {
      repository: service.repository,
      ownerId: service.ownerId,
      repositoryId: service.repositoryId,
      environment,
      policyStatements: [
        createCdkBootstrapAssumeRoleStatement(),
        new iam.PolicyStatement({
          actions: ['cloudformation:DescribeStacks'],
          resources: [
            `arn:${cdk.Aws.PARTITION}:cloudformation:${cdk.Aws.REGION}:${cdk.Aws.ACCOUNT_ID}:stack/${service.stackPrefix}*/*`,
          ],
        }),
        // public ECR の認証は、資材を持たない (匿名の pull の枠をアカウントの枠に替えるだけ)
        new iam.PolicyStatement({
          actions: ['ecr-public:GetAuthorizationToken', 'sts:GetServiceBearerToken'],
          resources: ['*'],
        }),
      ],
    });

    cdk.Tags.of(this).add('Application', 'nagiyu');
    cdk.Tags.of(this).add('Service', `${service.serviceName}-github-actions`);
    cdk.Tags.of(this).add('Environment', environment);
    cdk.Tags.of(this).add('ManagedBy', 'CDK');
  }
}
