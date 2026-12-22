#!/usr/bin/env bash
# Depois do destroy: pergunta a cada serviço, e não à API de tags, o que ainda existe em us-east-2.
# Lista tudo do que cobra por hora, de qualquer projeto; o resto, só o que tem o nome deste.
export AWS_REGION=us-east-2 AWS_PAGER='' MSYS_NO_PATHCONV=1
nome=carteira-digital-api
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

ver() { # rótulo, comando...
  local rotulo=$1 saida
  shift
  if ! saida=$(aws "$@" --output text 2>&1); then saida="ERRO: $saida"; fi
  saida=$(tr -d '\r' <<<"$saida" | tr -s '[:space:]' ' ' | sed 's/^ //;s/ $//')
  [[ "$saida" == None ]] && saida=''
  printf '%-34s %s\n' "$rotulo" "${saida:-nada}" >"$dir/$rotulo"
}

ver 'ECS clusters' ecs list-clusters --query clusterArns &
ver 'ECS definicoes ativas' ecs list-task-definitions --query taskDefinitionArns &
ver 'ELB balanceadores' elbv2 describe-load-balancers --query 'LoadBalancers[].LoadBalancerName' &
ver 'ELB grupos de destino' elbv2 describe-target-groups --query 'TargetGroups[].TargetGroupName' &
ver 'RDS instancias' rds describe-db-instances --query 'DBInstances[].[DBInstanceIdentifier,DBInstanceStatus]' &
ver 'RDS snapshots' rds describe-db-snapshots --query 'DBSnapshots[].DBSnapshotIdentifier' &
ver 'RDS backups automaticos' rds describe-db-instance-automated-backups --query 'DBInstanceAutomatedBackups[].DBInstanceIdentifier' &
ver 'RDS grupos de sub-rede' rds describe-db-subnet-groups --query "DBSubnetGroups[?DBSubnetGroupName=='$nome'].DBSubnetGroupName" &
ver 'ECR repositorios' ecr describe-repositories --query 'repositories[].repositoryName' &
wait
ver 'EC2 instancias' ec2 describe-instances --query 'Reservations[].Instances[].InstanceId' &
ver 'EC2 IPs elasticos' ec2 describe-addresses --query 'Addresses[].PublicIp' &
ver 'EC2 interfaces de rede' ec2 describe-network-interfaces --query 'NetworkInterfaces[].[NetworkInterfaceId,Description]' &
ver 'EC2 volumes' ec2 describe-volumes --query 'Volumes[].VolumeId' &
ver 'EC2 NAT' ec2 describe-nat-gateways --filter Name=state,Values=pending,available,deleting --query 'NatGateways[].NatGatewayId' &
ver 'VPC fora a padrao' ec2 describe-vpcs --filters Name=is-default,Values=false --query 'Vpcs[].VpcId' &
ver 'Logs' logs describe-log-groups --log-group-name-prefix "/ecs/$nome" --query 'logGroups[].logGroupName' &
ver 'SSM parametros' ssm describe-parameters --parameter-filters "Key=Name,Option=BeginsWith,Values=/$nome" --query 'Parameters[].Name' &
ver 'IAM papeis' iam list-roles --query "Roles[?starts_with(RoleName,'$nome')].RoleName" &
wait
cat "$dir"/*
! grep -qv ' nada$' "$dir"/* -h
