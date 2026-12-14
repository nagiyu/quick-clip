import * as cdk from 'aws-cdk-lib';
import * as batch from 'aws-cdk-lib/aws-batch';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import { getImageTag, grantErrorEventsWrite, importSharedVpc } from '@nagiyu/infra-common';
import type { QuickClipEnvironment } from './environment';

export interface BatchStackProps extends cdk.StackProps {
  environment: QuickClipEnvironment;
  storageBucket: s3.IBucket;
  jobsTable: dynamodb.ITable;
}

export class BatchStack extends cdk.Stack {
  public readonly jobQueueArn: string;
  public readonly jobDefinitionPrefix: string;
  public readonly jobDefinitionArns: string[];

  constructor(scope: Construct, id: string, props: BatchStackProps) {
    super(scope, id, props);

    const { vpc, publicSubnetIds } = importSharedVpc(this, 'SharedVpc', props.environment);

    const securityGroup = new ec2.SecurityGroup(this, 'BatchSecurityGroup', {
      vpc,
      description: 'QuickClip Batch security group',
      allowAllOutbound: true,
    });

    const executionRole = new iam.Role(this, 'BatchExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
      ],
    });

    // API キーは、ジョブ定義に平文で残さないよう、コンテナの起動のときにタスク実行ロールで Secrets Manager から読ませる。
    // シークレットは名前で指し、シークレットのスタックへの Export/Import を作らない
    const openAiApiKeySecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      'OpenAiApiKeySecret',
      `nagiyu-quick-clip-openai-api-key-${props.environment}`
    );
    openAiApiKeySecret.grantRead(executionRole);
    const openAiApiKeySecrets = [
      {
        name: 'OPENAI_API_KEY',
        // 値は JSON なので、apiKey のキーだけを取り出す
        valueFrom: `${openAiApiKeySecret.secretArn}:apiKey::`,
      },
    ];

    const jobRole = new iam.Role(this, 'BatchJobRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });
    props.storageBucket.grantReadWrite(jobRole);
    props.jobsTable.grantReadWriteData(jobRole);
    grantErrorEventsWrite(jobRole, props.environment);

    const batchLogGroup = new logs.LogGroup(this, 'BatchLogGroup', {
      logGroupName: `/aws/batch/nagiyu-quick-clip-${props.environment}`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const computeEnvironment = new batch.CfnComputeEnvironment(this, 'ComputeEnvironment', {
      computeEnvironmentName: `nagiyu-quick-clip-${props.environment}`,
      type: 'MANAGED',
      state: 'ENABLED',
      computeResources: {
        type: 'FARGATE',
        maxvCpus: 32,
        subnets: publicSubnetIds,
        securityGroupIds: [securityGroup.securityGroupId],
      },
    });

    const jobQueue = new batch.CfnJobQueue(this, 'JobQueue', {
      jobQueueName: `nagiyu-quick-clip-${props.environment}`,
      priority: 1,
      state: 'ENABLED',
      computeEnvironmentOrder: [
        {
          computeEnvironment: computeEnvironment.attrComputeEnvironmentArn,
          order: 1,
        },
      ],
    });

    const batchRepositoryName = `nagiyu-quick-clip-batch-ecr-${props.environment}`;
    const batchImage = `${this.account}.dkr.ecr.${this.region}.amazonaws.com/${batchRepositoryName}:${getImageTag()}`;
    const jobDefinitionPrefix = `nagiyu-quick-clip-${props.environment}`;

    // small ジョブ定義は当初 1 vCPU だったが、小サイズ×長尺(低ビットレート)動画では
    // FFmpeg 並列数(最大10)に対して CPU が不足しタイムアウトしていたため、4 vCPU に底上げする。
    // Fargate では 4 vCPU の最小メモリ要件が 8GB のため MEMORY も合わせて引き上げる。
    // timeout も 1h→2h に延長し、CPU 増強後も余裕を持って完走できるようにする。
    const smallJobDefinition = new batch.CfnJobDefinition(this, 'SmallJobDefinition', {
      jobDefinitionName: `${jobDefinitionPrefix}-small`,
      type: 'container',
      platformCapabilities: ['FARGATE'],
      containerProperties: {
        image: batchImage,
        resourceRequirements: [
          { type: 'VCPU', value: '4' },
          { type: 'MEMORY', value: '8192' },
        ],
        executionRoleArn: executionRole.roleArn,
        jobRoleArn: jobRole.roleArn,
        networkConfiguration: {
          assignPublicIp: 'ENABLED',
        },
        logConfiguration: {
          logDriver: 'awslogs',
          options: {
            'awslogs-group': batchLogGroup.logGroupName,
            'awslogs-region': this.region,
            'awslogs-stream-prefix': 'batch',
          },
        },
        environment: [
          {
            name: 'DYNAMODB_TABLE_NAME',
            value: props.jobsTable.tableName,
          },
          {
            name: 'S3_BUCKET',
            value: props.storageBucket.bucketName,
          },
          {
            name: 'AWS_REGION',
            value: this.region,
          },
          {
            name: 'ERROR_EVENTS_TABLE_NAME',
            value: `nagiyu-error-events-${props.environment}`,
          },
        ],
        secrets: openAiApiKeySecrets,
      },
      timeout: { attemptDurationSeconds: 2 * 3600 },
      retryStrategy: { attempts: 1 },
    });

    const largeJobDefinition = new batch.CfnJobDefinition(this, 'LargeJobDefinition', {
      jobDefinitionName: `${jobDefinitionPrefix}-large`,
      type: 'container',
      platformCapabilities: ['FARGATE'],
      containerProperties: {
        image: batchImage,
        resourceRequirements: [
          { type: 'VCPU', value: '8' },
          { type: 'MEMORY', value: '16384' },
        ],
        executionRoleArn: executionRole.roleArn,
        jobRoleArn: jobRole.roleArn,
        ephemeralStorage: {
          sizeInGiB: 30,
        },
        networkConfiguration: {
          assignPublicIp: 'ENABLED',
        },
        logConfiguration: {
          logDriver: 'awslogs',
          options: {
            'awslogs-group': batchLogGroup.logGroupName,
            'awslogs-region': this.region,
            'awslogs-stream-prefix': 'batch',
          },
        },
        environment: [
          {
            name: 'DYNAMODB_TABLE_NAME',
            value: props.jobsTable.tableName,
          },
          {
            name: 'S3_BUCKET',
            value: props.storageBucket.bucketName,
          },
          {
            name: 'AWS_REGION',
            value: this.region,
          },
          {
            name: 'ERROR_EVENTS_TABLE_NAME',
            value: `nagiyu-error-events-${props.environment}`,
          },
        ],
        secrets: openAiApiKeySecrets,
      },
      timeout: { attemptDurationSeconds: 3 * 3600 },
      retryStrategy: { attempts: 1 },
    });

    const xlargeJobDefinition = new batch.CfnJobDefinition(this, 'XlargeJobDefinition', {
      jobDefinitionName: `${jobDefinitionPrefix}-xlarge`,
      type: 'container',
      platformCapabilities: ['FARGATE'],
      containerProperties: {
        image: batchImage,
        resourceRequirements: [
          { type: 'VCPU', value: '8' },
          { type: 'MEMORY', value: '16384' },
        ],
        executionRoleArn: executionRole.roleArn,
        jobRoleArn: jobRole.roleArn,
        ephemeralStorage: {
          sizeInGiB: 60,
        },
        networkConfiguration: {
          assignPublicIp: 'ENABLED',
        },
        logConfiguration: {
          logDriver: 'awslogs',
          options: {
            'awslogs-group': batchLogGroup.logGroupName,
            'awslogs-region': this.region,
            'awslogs-stream-prefix': 'batch',
          },
        },
        environment: [
          {
            name: 'DYNAMODB_TABLE_NAME',
            value: props.jobsTable.tableName,
          },
          {
            name: 'S3_BUCKET',
            value: props.storageBucket.bucketName,
          },
          {
            name: 'AWS_REGION',
            value: this.region,
          },
          {
            name: 'ERROR_EVENTS_TABLE_NAME',
            value: `nagiyu-error-events-${props.environment}`,
          },
        ],
        secrets: openAiApiKeySecrets,
      },
      timeout: { attemptDurationSeconds: 8 * 3600 },
      retryStrategy: { attempts: 1 },
    });

    this.jobQueueArn = jobQueue.attrJobQueueArn;
    this.jobDefinitionPrefix = jobDefinitionPrefix;
    this.jobDefinitionArns = [
      smallJobDefinition.attrJobDefinitionArn,
      largeJobDefinition.attrJobDefinitionArn,
      xlargeJobDefinition.attrJobDefinitionArn,
    ];

    new cdk.CfnOutput(this, 'BatchJobQueueArn', {
      value: this.jobQueueArn,
    });

    new cdk.CfnOutput(this, 'BatchJobDefinitionPrefix', {
      value: this.jobDefinitionPrefix,
    });

    new cdk.CfnOutput(this, 'BatchJobDefinitionArns', {
      value: cdk.Fn.join(',', this.jobDefinitionArns),
    });
  }
}
